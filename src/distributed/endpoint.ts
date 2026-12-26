import { estimateStage, StageError, width, type Range } from './model.ts'
import type { RandomAccessSource } from '../storage/types.ts'
import type { InferenceTransport } from './transport.ts'

export interface Owner extends Range {
  context: number
  budgetBytes: number
  source: Blob | RandomAccessSource
}

/** Race an uncooperative provider against disposal without leaving listeners behind. */
export function bounded<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

export function admit(owner: Owner, coordinator: boolean) {
  const plan = estimateStage(owner, owner?.context, coordinator)
  if (
    !Number.isSafeInteger(owner.budgetBytes) ||
    owner.budgetBytes < plan.bytes
  )
    throw new StageError(
      'budget',
      'Stage requires ' + plan.bytes + ' bytes plus staging and host reserves',
    )
  if (
    !(owner.source instanceof Blob) &&
    typeof owner.source?.read !== 'function'
  )
    throw new StageError('configuration', 'Missing stage source')
  return plan
}

/** One worker per lease, single outstanding call and bounded verified range reads. */
export function endpoint(
  owner: Owner,
  coordinator: boolean,
  signal: AbortSignal,
) {
  const plan = admit(owner, coordinator)
  signal.throwIfAborted()
  let worker: Worker
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), {
      type: 'module',
    })
  } catch {
    throw new StageError('unavailable', 'Module worker unavailable')
  }
  const stop = new AbortController()
  const life = AbortSignal.any([signal, stop.signal])
  life.addEventListener('abort', () => worker.terminate(), { once: true })
  async function call<T = void>(data: object): Promise<T> {
    life.throwIfAborted()
    return bounded(
      new Promise<T>((resolve, reject) => {
        worker.onerror = worker.onmessageerror = () =>
          reject(new StageError('unavailable', 'Stage worker failed'))
        worker.onmessage = ({ data }) =>
          data.error
            ? reject(
                new StageError(
                  data.error === 'integrity' ? 'integrity' : 'unavailable',
                  data.error,
                ),
              )
            : resolve(data.result)
        worker.postMessage(data)
      }),
      life,
    )
  }
  async function load() {
    await call({ plan })
    const { source } = owner
    for (const span of plan.spans) {
      for (let at = 0; at < span.bytes;) {
        life.throwIfAborted()
        const length = Math.min(2 ** 20, span.bytes - at),
          offset = span.offset + at
        const bytes = await bounded(
          source instanceof Blob
            ? source
                .slice(offset, offset + length)
                .arrayBuffer()
                .then((b) => new Uint8Array(b))
            : source.read(offset, length, { signal: life }),
          life,
        )
        if (!(bytes instanceof Uint8Array) || bytes.length !== length)
          throw new StageError('integrity', 'Incomplete stage range')
        at += length
        await call({ bytes, sha: at === span.bytes ? span.sha : undefined })
      }
    }
  }
  return {
    load,
    apply: (value: number | Float32Array, pos: number): Promise<Float32Array> =>
      call({ value, pos }),
    finish: (finish: Float32Array): Promise<number> => call({ finish }),
    dispose: () => stop.abort(),
  }
}

export function check(ok: unknown): asserts ok {
  if (!ok)
    throw new StageError(
      'protocol',
      'Invalid, stale or out-of-order stage request',
    )
}
export const newSessionId = () =>
  crypto.getRandomValues(new Uint32Array(4)).join('-')
export function identity(session: string) {
  check(
    typeof session === 'string' &&
      /^(?:[0-9]{1,10}-){3}[0-9]{1,10}$/.test(session),
  )
  const ids = session.split('-').map(Number)
  check(ids.every((n) => n <= 0xffffffff) && ids.join('-') === session)
  return ids
}
// LE uint32 version/op, session[4], generation, position, layer pair, context. Response echoes header.
export function packet(
  session: string,
  generation: number,
  plan: Range & { context: number },
  pos: number,
  x?: Float32Array,
) {
  const data = new Uint8Array(36 + (x ? width * 4 : 0))
  new Uint32Array(data.buffer, 0, 9).set([
    x ? 258 : pos === 0 ? 257 : 259,
    ...identity(session),
    generation,
    pos,
    plan.start * 256 + plan.end,
    plan.context,
  ])
  if (x) new Float32Array(data.buffer, 36).set(x)
  return data
}
export function activation(data: Uint8Array) {
  check(data.length === 36 + width * 4)
  const x = new Float32Array(Uint8Array.from(data).buffer, 36)
  check(x.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7))
  return x
}

/** Bind exactly one consenting helper to a trusted coordinator, session and layer assignment. */
export function serveStage(
  config: Owner & {
    transport: InferenceTransport
    coordinator: string
    session: string
  },
) {
  const owner = { ...config }
  const { transport, coordinator, session } = owner
  const plan = admit(owner, false)
  identity(session)
  checkTransport(transport)
  check(typeof coordinator === 'string' && coordinator.length > 0)
  let generation = 0,
    next = 0,
    busy = false,
    closed = false
  let active: ReturnType<typeof endpoint> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  function release() {
    clearTimeout(timer)
    active?.dispose()
    active = undefined
  }
  const off = transport.listen(async (peer, raw, signal) => {
    check(
      !closed &&
        peer === coordinator &&
        raw instanceof Uint8Array &&
        (raw.length === 36 || raw.length === 36 + width * 4),
    )
    if (busy) throw new StageError('busy', 'One operation per helper')
    signal.throwIfAborted()
    const data = Uint8Array.from(raw)
    const [op, , , , , gen, pos] = new Uint32Array(data.buffer, 0, 9)
    const x = raw.length > 36 ? activation(data) : undefined
    const expected = packet(session, gen, plan, pos, x)
    check(data.subarray(0, 36).every((v, i) => v === expected[i]))
    if (op === 257) check(gen > generation)
    else
      check(
        active &&
          gen === generation &&
          ((op === 259 && pos === 1) ||
            (op === 258 && pos === next && pos < plan.context)),
      )
    busy = true
    clearTimeout(timer)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)])
    deadline.addEventListener('abort', release, { once: true })
    try {
      if (op === 257) {
        release()
        generation = gen
        next = 0
        active = endpoint(owner, false, new AbortController().signal)
        await active.load()
      } else if (x) {
        const before = performance.now()
        const result = await active!.apply(x, pos)
        new Float32Array(data.buffer, 36).set(result)
        next++
        const reply = new Uint8Array(data.length + 8)
        reply.set(data)
        new DataView(reply.buffer).setFloat64(
          data.length,
          performance.now() - before,
          true,
        )
        deadline.throwIfAborted()
        check(!closed)
        timer = setTimeout(release, 90000)
        return reply
      } else release()
      deadline.throwIfAborted()
      check(!closed)
      if (active) timer = setTimeout(release, 90000)
      return data
    } catch (error) {
      release()
      throw error
    } finally {
      deadline.removeEventListener('abort', release)
      busy = false
    }
  })
  const unwatch = transport.disconnected((peer) => {
    if (peer === coordinator) dispose()
  })
  function dispose() {
    if (!closed) {
      closed = true
      off()
      unwatch()
      release()
    }
  }
  return dispose
}

export function checkTransport(port: InferenceTransport) {
  if (
    typeof port?.request !== 'function' ||
    typeof port?.listen !== 'function' ||
    typeof port?.disconnected !== 'function'
  )
    throw new StageError('configuration', 'Invalid inference transport')
}
