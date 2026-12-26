import type { Room, Payload } from '@hydra-mesh/peer-network'
import { head } from './model.ts'
import { frame, readFrame } from './frame.ts'

type Plan = { lease: string; begin: number; end: number }
type Options = {
  workerUrl: string
  room?: Room
  targets?: string[]
  budgetBytes?: number
  workers?: number
  count: number
  signal: AbortSignal
  onToken?: (text: string, pos: number) => void
}
export const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const topic = 'stage-v1'

export function checkBudget(
  bytes: number,
  layers: number,
  coordinator: boolean,
) {
  if (
    !Number.isInteger(layers) ||
    layers < 1 ||
    layers > 5 ||
    typeof coordinator !== 'boolean'
  )
    throw RangeError('Bad stage dimensions')
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw RangeError('Bad weight and KV budget')
  const needed = layers * (181760 + 131072) + (coordinator ? 131328 : 0)
  if (needed > bytes)
    throw RangeError('Weight and KV budget exceeded, need ' + needed + ' bytes')
  return needed
}

function checkPlan(input: unknown): asserts input is Plan {
  const { lease, begin, end } = (input ?? {}) as Plan
  if (
    typeof lease !== 'string' ||
    !/^[0-9a-f]{32}$/.test(lease) ||
    !Number.isInteger(begin) ||
    !Number.isInteger(end) ||
    begin < 0 ||
    begin >= end ||
    end > 5
  )
    throw Error('Bad layer assignment')
}

/** A single-flight worker. Rejects cross-generation input and duplicate positions. */
export class Endpoint {
  private readonly url: string
  constructor(workerUrl: string) {
    this.url = workerUrl
  }
  private worker?: Worker
  private next = 0
  private lease = ''
  private cancel?: () => void
  private timer?: number

  stop() {
    this.cancel?.()
    this.worker?.terminate()
    clearTimeout(this.timer)
    this.worker = undefined
    this.lease = ''
  }

  async rpc(data: Payload, signal: AbortSignal): Promise<Payload> {
    signal.throwIfAborted()
    if (this.cancel) throw Error('Stage busy')
    const step = data instanceof Uint8Array
    if (step) readFrame(data, this.lease, this.next)
    else if (typeof data === 'string') {
      if (!this.worker || data !== this.lease) throw Error('Expired lease')
      data = 'stats'
    } else {
      checkPlan(data)
      this.stop()
      this.next = 0
      this.lease = data.lease
      // WebKit can reject a second cached module worker under COEP.
      const url = new URL(this.url, location.href)
      url.searchParams.set('run', nonce())
      this.worker = new Worker(url, { type: 'module' })
    }
    const w = this.worker
    if (!w) throw Error('Stage inactive')
    clearTimeout(this.timer)
    try {
      const answer = await new Promise<Payload>((resolve, reject) => {
        this.cancel = () => reject(Error('Stage interrupted'))
        signal.addEventListener('abort', this.cancel, { once: true })
        w.onerror = () => reject(Error('Stage worker failed'))
        w.onmessageerror = this.cancel
        w.onmessage = ({ data }) => resolve(data)
        w.postMessage(data)
      })
      signal.throwIfAborted()
      if (step) {
        readFrame(answer, this.lease, this.next)
        this.next++
      }
      this.timer = window.setTimeout(() => this.stop(), 30000)
      return answer
    } catch (e) {
      this.stop()
      throw e
    } finally {
      if (this.cancel) signal.removeEventListener('abort', this.cancel)
      this.cancel = undefined
    }
  }
}

/** Install only after consent. One trusted coordinator per room. */
export function serve(
  room: Room,
  report: (s: string) => void,
  budget: () => number,
  workerUrl: string,
) {
  const endpoint = new Endpoint(workerUrl)
  let owner = ''
  const off = room.handleRequest(topic, async ({ peerId, data, signal }) => {
    if (owner && peerId !== owner)
      throw Error('Another coordinator owns this participant')
    if (typeof data === 'object' && !(data instanceof Uint8Array)) {
      checkPlan(data)
      try {
        checkBudget(budget(), data.end - data.begin, false)
      } catch (e) {
        report('Insufficient local budget for these layers')
        throw e
      }
      owner = peerId
      report('Loading layers ' + data.begin + ' through ' + (data.end - 1))
    }
    const result = await endpoint.rpc(data, signal)
    if (typeof data === 'string') {
      report('Finished · ' + JSON.stringify(result))
      endpoint.stop()
    }
    return result
  })
  const unwatch = room.onPeer(({ type, peer }) => {
    if (peer.peerId === owner && type === 'left') {
      owner = ''
      endpoint.stop()
      report('Coordinator left')
    }
  })
  return () => {
    off()
    unwatch()
    endpoint.stop()
  }
}

/** Execute a single autoregressive sequence. Keep committed tokens for loss recovery. */
export async function generate(options: Options) {
  const {
    room,
    targets = [],
    workers = 1,
    budgetBytes = 2097152,
    count,
    signal,
    onToken,
  } = options
  if (!Number.isInteger(count) || count < 1 || count > 512)
    throw RangeError('Expected 1–512 tokens')
  if (
    !Array.isArray(targets) ||
    targets.some((id) => typeof id !== 'string' || !id) ||
    !Number.isInteger(workers) ||
    workers < 1 ||
    workers > 5 ||
    targets.length > 2 ||
    (targets.length &&
      (!room || workers !== 1 || new Set(targets).size !== targets.length))
  )
    throw RangeError(
      'Use 1–5 local workers or 1 local worker plus 1–2 remote peers',
    )
  signal.throwIfAborted()
  checkBudget(budgetBytes, Math.ceil(5 / (1 + targets.length)), true)
  if (typeof options.workerUrl !== 'string' || !options.workerUrl)
    throw TypeError('Expected worker URL')
  if (
    targets.some(
      (id) =>
        !room!.peers.some((p) => p.peerId === id && p.state === 'connected'),
    )
  )
    throw Error('A participant disconnected before loading')
  const start = performance.now()
  const decoder = await head(
    AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  )
  const tokens: number[] = []
  let story = '',
    bytes = 0,
    requests = 0,
    waitMs = 0
  const trials = []
  const times: number[] = []
  const endpoints: Endpoint[] = []
  const leaseSignal = () =>
    AbortSignal.any([signal, AbortSignal.timeout(10000)])
  let recovery: null | {
    committed: number
    cause: string
    nextMs: number
    failedStepMs: number
  } = null
  let firstMs = 0,
    stepStart = 0
  let recoveryStart = 0
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const lease = nonce()
      const peers = attempt ? [] : targets
      const size = workers + peers.length
      if (attempt) checkBudget(budgetBytes, 5, true)
      const stages = Array.from({ length: size }, (_, i) => {
        const local = i < workers ? new Endpoint(options.workerUrl) : null
        if (local) endpoints.push(local)
        return async (data: Payload) => {
          if (local) return await local.rpc(data, leaseSignal())
          const before = performance.now()
          const target = peers[i - workers]
          const lost = new AbortController()
          const off = room!.onPeer((e) => {
            if (e.peer.peerId === target && e.type === 'left') lost.abort()
          })
          const value = await room!
            .request(topic, data, {
              target,
              signal: AbortSignal.any([signal, lost.signal]),
              timeoutMs: data instanceof Uint8Array ? 2000 : 10000,
            })
            .finally(off)
          if (data instanceof Uint8Array && value instanceof Uint8Array) {
            requests++
            bytes += data.byteLength + value.byteLength
            waitMs += performance.now() - before
          }
          return value
        }
      })
      const plans = stages.map((_, i) => ({
        lease,
        begin: Math.ceil((5 * i) / size),
        end: Math.ceil((5 * (i + 1)) / size),
      }))
      const ownership = await Promise.all(
        stages.map(async (call, i) => {
          const plan = plans[i]
          const raw = await call(plan)
          if (!Array.isArray(raw) || raw.length !== plan.end - plan.begin)
            throw Error('Stage allocation mismatch')
          return raw.map((entry, j) => {
            if (
              !entry ||
              typeof entry !== 'object' ||
              Array.isArray(entry) ||
              entry.id !== plan.begin + j ||
              entry.kvBytes !== 131072 ||
              entry.weightBytes !== 181760
            )
              throw Error('Stage ownership mismatch')
            return {
              id: entry.id,
              weightBytes: entry.weightBytes,
              kvBytes: entry.kvBytes,
            }
          })
        }),
      )
      const loadMs = performance.now() - (attempt ? recoveryStart : start)
      const trial: { ownership: Payload[]; loadMs: number; stats?: Payload[] } =
        { ownership, loadMs }
      trials.push(trial)
      try {
        for (let pos = 0; pos < count; pos++) {
          const before = performance.now()
          stepStart = before
          let packet = frame(lease, pos, decoder.start(tokens[pos - 1] ?? 1))
          for (const call of stages) {
            const reply = await call(packet)
            readFrame(reply, lease, pos)
            packet = reply as typeof packet
          }
          const id = decoder.finish(readFrame(packet, lease, pos))
          signal.throwIfAborted()
          if (pos < tokens.length) {
            if (tokens[pos] !== id) throw Error('Recovery diverged')
            continue
          }
          if (recovery && pos === recovery.committed)
            recovery.nextMs = performance.now() - recoveryStart
          if (pos === 0) firstMs = performance.now() - start
          tokens.push(id)
          story += decoder.decode(id)
          times.push(performance.now() - before)
          onToken?.(story, pos)
        }
        trial.stats = await Promise.all(
          stages.map(async (call) => {
            const raw = await call(lease)
            if (
              !raw ||
              typeof raw !== 'object' ||
              !('position' in raw) ||
              raw.position !== count ||
              !('computeMs' in raw) ||
              typeof raw.computeMs !== 'number' ||
              !Number.isFinite(raw.computeMs) ||
              raw.computeMs < 0
            )
              throw Error('Invalid stage metrics')
            return { position: raw.position, computeMs: raw.computeMs }
          }),
        )
        break
      } catch (e) {
        signal.throwIfAborted()
        if (!peers.length || count === tokens.length) throw e
        endpoints.forEach((endpoint) => endpoint.stop())
        recoveryStart = performance.now()
        recovery = {
          committed: tokens.length,
          cause: e instanceof Error ? e.name : 'failure',
          nextMs: 0,
          failedStepMs: recoveryStart - stepStart,
        }
      }
    }
    const sorted = times.slice().sort((a, b) => a - b)
    const elapsedMs = performance.now() - start
    return {
      budgetBytes,
      model: 'stories260K',
      backend: 'JS CPU FP32',
      workers,
      remoteCount: targets.length,
      tokens,
      story: story.trim(),
      trials,
      headBytes: decoder.weightBytes,
      elapsedMs,
      ttftMs: firstMs,
      medianMs: sorted[Math.ceil(count / 2) - 1],
      p95Ms: sorted[Math.ceil(count * 0.95) - 1],
      tokensPerSecond: (1000 * count) / elapsedMs,
      bytes,
      requests,
      waitMs,
      recovery,
    }
  } finally {
    endpoints.forEach((endpoint) => endpoint.stop())
  }
}
