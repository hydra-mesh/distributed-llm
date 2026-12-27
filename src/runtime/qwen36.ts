import { qwen36Memory } from '../advisor/qwen36.ts'
import type { DeviceAssignment } from '../advisor/session.ts'
import type { InferenceTransport } from '../distributed/transport.ts'
import { checkTransport, identity } from '../distributed/endpoint.ts'
import { openQwenWorker } from './qwen/client.mjs'
import { qwen36Profile } from '../advisor/qwen36.ts'

export interface Qwen36Options {
  assignment: DeviceAssignment
  /** One authenticated counterpart. Both sides use the same fresh newSessionId(). */
  peer?: string
  /** Coordinator only. Exact execution order after the local range. */
  targets?: readonly { peer: string; start: number; end: number }[]
  session: string
  transport?: InferenceTransport
  /** Leased Blobs verified by the host against the pinned per-part digests. */
  parts: ReadonlyMap<number, Blob>
  /** Explicit expert cache per worker, separate from dense tensors and state. */
  cacheBytes: number
  /** Opt-in two-owner routing. Helper leases these extra preceding parts. */
  maxExpertBanks?: number
  /** Coordinator only. Choose the last N local layers to offload at this position. */
  chooseExpertBanks?: (
    position: number,
    signal: AbortSignal,
  ) => number | Promise<number>
  signal?: AbortSignal
}
export interface Qwen36Result {
  tokens: number[]
  finishReason: 'stop' | 'length'
  reusedTokens: number
  firstMs: number
  elapsedMs: number
}
export interface Qwen36Stats {
  layerCalls: number
  expertCalls: number
  sharedCalls: number
  expertBytes: number
  hitBytes: number
  cacheLimitBytes: number
  cacheBytes: number
  bypassBytes: number
  denseBytes: number
  peakCacheBytes: number
  routedRequests: number
  requests: number
  shard: { base: number; bytes: number; split: number }
}

export function validateQwen36Stage(o: Qwen36Options) {
  const { assignment: a, peer, parts, cacheBytes } = o
  const owner = a?.owner

  identity(o.session)
  const { model, code } = qwen36Profile(
    a?.modelId?.slice('Qwen3.6-35B-A3B-'.length) ?? '',
  )
  const sizes = [model.sharedBytes, ...model.blockBytes]
  if (
    !owner ||
    !a.id ||
    owner.id !== a.id ||
    a.sha256 !== model.files[0].sha256 ||
    a.modelId !== model.id ||
    !Number.isInteger(a.contextTokens) ||
    a.contextTokens < 2 ||
    a.contextTokens > 131072 ||
    !Number.isSafeInteger(cacheBytes) ||
    cacheBytes < 0 ||
    cacheBytes > 2 ** 31 ||
    !Number.isSafeInteger(owner.ramBytes) ||
    cacheBytes > owner.ramBytes
  )
    throw Error('Invalid Qwen3.6 assignment, context or cache')
  const { start, end } = owner
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > 40 ||
    start >= end
  )
    throw Error('Invalid Qwen3.6 assignment')
  const fixed = qwen36Memory(
    a.contextTokens,
    start,
    end,
    cacheBytes,
    model.quant,
  ).fixedBytes
  const maxCache = Math.min(
    2 ** 31,
    owner.ramBytes - fixed,
    owner.cacheBytes ?? 2 ** 31,
  )
  if (!Number.isSafeInteger(maxCache) || maxCache < cacheBytes)
    throw Error('Insufficient Qwen3.6 RAM assignment')
  const validPeer = (id: unknown) =>
    typeof id === 'string' && id.trim() && id !== a.id
  const targets = start
    ? []
    : (o.targets?.map(({ peer, start, end }) => ({ peer, start, end })) ??
      (peer === undefined ? [] : [{ peer, start: end, end: 40 }]))
  if (start || end < 40) {
    if (!o.transport) throw Error('Missing transport')
    checkTransport(o.transport)
  }
  if (
    (start && !validPeer(peer)) ||
    (o.targets && (start || peer !== undefined)) ||
    targets.length > 31 ||
    new Set(targets.map((t) => t.peer)).size !== targets.length
  )
    throw Error('Invalid Qwen3.6 peer assignment')
  let next = end
  for (const t of targets) {
    if (
      !validPeer(t.peer) ||
      t.start !== next ||
      !Number.isInteger(t.end) ||
      t.end <= next ||
      t.end > 40
    )
      throw Error('Invalid Qwen3.6 target assignment')
    next = t.end
  }
  if (!start && next !== 40) throw Error('Incomplete stage coverage')
  const capacity = o.maxExpertBanks ?? 0
  if (
    !Number.isInteger(capacity) ||
    capacity < 0 ||
    capacity > (start || end) ||
    (capacity && (start ? end !== 40 : targets.length !== 1)) ||
    (capacity && !start
      ? typeof o.chooseExpertBanks !== 'function'
      : o.chooseExpertBanks !== undefined)
  )
    throw Error('Invalid Qwen3.6 expert grant')
  const ownedFirst = start === 0 ? 0 : start + 1
  const first = start ? ownedFirst - capacity : 0
  if (owner.parts.length !== end - ownedFirst + 1)
    throw Error('Incomplete stage')
  const blobs: Blob[] = []
  for (let id = first; id <= end; id++) {
    const file = parts.get(id)
    if (
      (id >= ownedFirst && owner.parts[id - ownedFirst] !== id) ||
      !(file instanceof Blob) ||
      file.size !== sizes[id]
    )
      throw Error('Invalid or missing Qwen3.6 part ' + id)
    blobs.push(file)
  }
  return {
    capacity,
    maxCache,
    targets,
    start,
    end,
    rank: start === 0 ? 0 : 1,
    split: start || end,
    fileOffset: sizes.slice(0, first).reduce((a, b) => a + b, 0),
    quant: model.quant,
    code,
    file: new Blob(blobs),
    context: a.contextTokens,
  }
}

// Bind the pinned quantization in the low byte. Echo the session, boundary, context and position on every reply.
function header(
  code: number,
  ids: number[],
  start: number,
  end: number,
  context: number,
  sequence: number,
  pos: number,
  banks?: number,
  ordinal = 0,
) {
  return new Uint8Array(
    Uint32Array.of(
      (banks === undefined ? 0x51333602 : 0x51333603) + 2 * code,
      ...ids,
      start,
      end,
      context,
      sequence,
      pos,
      ...(banks === undefined ? [] : [banks, ordinal]),
    ).buffer,
  )
}
function packet(h: Uint8Array, data: Uint8Array) {
  const out = new Uint8Array(h.length + data.length)
  out.set(h)
  out.set(data, h.length)
  return out
}
function body(h: Uint8Array, frame: Uint8Array, length: number) {
  if (
    !(frame instanceof Uint8Array) ||
    frame.length !== h.length + length ||
    !h.every((v, i) => frame[i] === v)
  )
    throw Error('Invalid or stale Qwen3.6 frame')
  return frame.slice(h.length)
}

/** Experimental greedy CPU inference. One active generation per group. */
export async function openQwen36Stage(options: Qwen36Options) {
  const { signal, transport, peer, session, cacheBytes } = options
  signal?.throwIfAborted()
  const {
    quant,
    code,
    capacity,
    maxCache,
    targets,
    start,
    end,
    rank,
    split,
    fileOffset,
    file,
    context,
  } = validateQwen36Stage(options)
  const ids = identity(session)
  const response = await fetch(
    new URL('./qwen36.wasm', import.meta.url),
    { signal },
  )
  if (!response.ok) throw Error('Cannot load Qwen3.6 WASM')
  const baseHeaderBytes = header(
    code,
    ids,
    start,
    end,
    context,
    0,
    0,
  ).byteLength
  let banks = 0,
    ordinal = 0,
    routedRequests = 0
  const choose = options.chooseExpertBanks
  let position = 0,
    sequence = 0,
    requests = 0,
    busy = false,
    closed = false
  let emit: ((token: number) => void) | undefined
  let prefix: number[] = []

  const worker = await openQwenWorker({
    quant,
    openModel: () => file,
    fileOffset,
    rank,
    split,
    start,
    end,
    context,
    onToken: (token) => emit?.(token),
    cache: cacheBytes,
    mode: capacity ? 'adaptive' : 'layers',
    async chooseBanks(pos, deadline) {
      if (!choose || pos !== position || ordinal)
        throw Error('Unexpected routing decision')
      const next = await choose(pos, deadline)
      if (!Number.isInteger(next) || next < 0 || next > capacity)
        throw Error('Exceeded expert grant')
      banks = next
      return next
    },
    signal,
    wasm: await response.arrayBuffer(),
    async request(data, deadline) {
      const expert = ordinal < banks
      const index = expert ? end - banks + ordinal : position
      if (
        rank ||
        position >= context ||
        data[4] !== (expert ? 8 : 0) ||
        new DataView(data.buffer, data.byteOffset).getUint32(0, true) !== index
      )
        throw Error('Unexpected Qwen3.6 position')
      for (const target of targets) {
        deadline.throwIfAborted()
        const h = header(
          code,
          ids,
          target.start,
          target.end,
          context,
          sequence,
          position,
          capacity ? banks : undefined,
          ordinal,
        )
        const reply = body(
          h,
          await transport!.request(target.peer, packet(h, data), deadline),
          expert ? 65536 : 8192,
        )
        deadline.throwIfAborted()
        requests++
        if (expert) {
          ordinal++
          routedRequests++
          return reply
        }
        data.set(reply, 16)
      }
      position++
      ordinal = 0
      return data.slice(16)
    },
  })
  let off: (() => void) | undefined, unwatch: (() => void) | undefined
  function close(reason?: unknown) {
    if (closed) return
    closed = true
    prefix = []
    emit = undefined
    signal?.removeEventListener('abort', cancel)
    worker.close(reason)
    try {
      off?.()
    } finally {
      unwatch?.()
    }
  }
  const cancel = () => close(signal?.reason)
  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    if (rank || targets.length)
      unwatch = transport!.disconnected((id) => {
        if (id === peer || targets.some((t) => t.peer === id))
          close(Error('Qwen3.6 peer left'))
      })
    if (rank)
      off = transport!.listen(async (sender, frame, abort) => {
        abort.throwIfAborted()
        if (sender !== peer || busy || closed)
          throw Error('Unexpected Qwen3.6 peer or position')
        // A routed position has zero or more ordered expert requests and one layer request.
        if (
          !(frame instanceof Uint8Array) ||
          frame.length !== baseHeaderBytes + (capacity ? 8 : 0) + 8208
        )
          throw Error('Invalid Qwen3.6 frame')
        const count = capacity
          ? new DataView(frame.buffer, frame.byteOffset).getUint32(
              baseHeaderBytes,
              true,
            )
          : 0
        if (count > capacity || (ordinal && count !== banks))
          throw Error('Exceeded or changed expert grant')
        const make = (seq: number, pos: number) =>
          header(
            code,
            ids,
            start,
            end,
            context,
            seq,
            pos,
            capacity ? count : undefined,
            ordinal,
          )
        const fresh = make(sequence + 1, 0)
        const reset =
          !ordinal && position > 0 && fresh.every((v, i) => frame[i] === v)
        const expected = reset ? 0 : position
        if (expected >= context) throw Error('Context exhausted')
        const h = reset ? fresh : make(sequence, position)
        const payload = body(h, frame, 8208)
        const expert = ordinal < count
        const n = expert ? 8 : 0
        if (
          new DataView(payload.buffer, payload.byteOffset).getUint32(
            0,
            true,
          ) !== (expert ? start - count + ordinal : expected) ||
          payload[4] !== n ||
          new Set(payload.subarray(5, 5 + n)).size !== n ||
          payload.subarray(5 + n, 16).some(Boolean)
        )
          throw Error('Wrong Qwen3.6 position or expert selection')
        busy = true
        const stop = () => close(abort.reason)
        abort.addEventListener('abort', stop, { once: true })
        try {
          const reply = await worker.call<Uint8Array>({
            op: 'serve',
            payload,
            banks: count,
            reset,
          })
          if (reset) sequence++
          banks = count
          if (expert) {
            ordinal++
            routedRequests++
            position = expected
          } else {
            position = expected + 1
            ordinal = 0
          }
          requests++
          return packet(h, reply)
        } catch (e) {
          close(e)
          throw e
        } finally {
          busy = false
          abort.removeEventListener('abort', stop)
        }
      })
  } catch (e) {
    close(e)
    throw e
  }
  return {
    close,
    async resizeCache(bytes: number): Promise<number> {
      if (
        busy ||
        closed ||
        !Number.isSafeInteger(bytes) ||
        bytes < 0 ||
        bytes > maxCache
      )
        throw Error('Invalid cache resize or busy stage')
      return worker.call<number>({ op: 'resize', bytes })
    },
    async stats(): Promise<Qwen36Stats> {
      const stats = await worker.call<Qwen36Stats>({ op: 'stats' })
      return { ...stats, requests, routedRequests }
    },
    async generate({
      prompt,
      maxTokens,
      reusePrefix = false,
      onToken,
    }: {
      prompt: readonly number[]
      maxTokens: number
      reusePrefix?: boolean
      onToken?: (token: number) => void
    }): Promise<Qwen36Result> {
      if (
        rank ||
        busy ||
        sequence >= 0xffffffff ||
        closed ||
        !Array.isArray(prompt) ||
        !prompt.length ||
        !Number.isInteger(maxTokens) ||
        maxTokens < 1 ||
        prompt.length + maxTokens > context ||
        Array.from(prompt).some(
          (t) => !Number.isInteger(t) || t < 0 || t >= 248320,
        )
      )
        throw Error('Invalid Qwen3.6 generation or used stage')
      busy = true
      emit = onToken
      const input = [...prompt]
      const reuse =
        reusePrefix &&
        prefix.length < input.length &&
        prefix.every((id, i) => input[i] === id)
      const offset = reuse ? prefix.length : 0
      const reset = prefix.length > 0 && !reuse
      if (reset) {
        sequence++
        position = 0
      }

      try {
        const result = await worker.call<
          Omit<Qwen36Result, 'finishReason' | 'reusedTokens'>
        >({
          op: 'generate',
          input,
          offset,
          reset,
          stream: !!onToken,
          count: maxTokens,
        })
        prefix = input.concat(result.tokens.slice(0, -1))
        const stopped = result.tokens.at(-1) === 248046
        if (stopped) result.tokens.pop()
        return {
          ...result,
          reusedTokens: offset,
          finishReason: stopped ? 'stop' : 'length',
        }
      } catch (e) {
        close(e)
        throw e
      } finally {
        busy = false
        emit = undefined
      }
    },
  }
}
