import type { DeviceAssignment } from '../advisor/session.ts'
import type { InferenceTransport } from '../distributed/transport.ts'
import { checkTransport, identity } from '../distributed/endpoint.ts'
import { openQwenWorker } from './qwen/client.mjs'
import manifest from '../../lab/moe/parts-q4.json' with { type: 'json' }

export interface Qwen36Options {
  assignment: DeviceAssignment
  /** One authenticated counterpart. Both sides use the same fresh newSessionId(). */
  peer: string
  session: string
  transport: InferenceTransport
  /** Leased Blobs verified by the host against the pinned per-part digests. */
  parts: ReadonlyMap<number, Blob>
  /** Explicit expert LRU per worker, separate from dense tensors and state. */
  cacheBytes: number
  signal?: AbortSignal
}
export interface Qwen36Result {
  tokens: number[]
  finishReason: 'stop' | 'length'
  firstMs: number
  elapsedMs: number
}
export interface Qwen36Stats {
  layerCalls: number
  expertCalls: number
  sharedCalls: number
  expertBytes: number
  hitBytes: number
  peakCacheBytes: number
  requests: number
  shard: { base: number; bytes: number; split: number }
}

export function validateQwen36Stage(o: Qwen36Options) {
  const { assignment: a, peer, parts, cacheBytes } = o
  const owner = a?.owner
  checkTransport(o.transport)
  identity(o.session)
  if (
    !owner ||
    !a.id ||
    owner.id !== a.id ||
    typeof peer !== 'string' ||
    !peer.trim() ||
    peer === a.id ||
    a.sha256 !== manifest.sha256 ||
    a.modelId !== 'Qwen3.6-35B-A3B-UD-Q4_K_M' ||
    !Number.isInteger(a.contextTokens) ||
    a.contextTokens < 2 ||
    a.contextTokens > 512 ||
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
    start >= end ||
    (start === 0) === (end === 40)
  )
    throw Error('Expected two complementary Qwen3.6 stages')
  const first = start === 0 ? 0 : start + 1
  if (owner.parts.length !== end - first + 1) throw Error('Incomplete stage')
  const blobs: Blob[] = []
  for (let id = first; id <= end; id++) {
    const span = manifest.parts[id],
      file = parts.get(id)
    if (
      owner.parts[id - first] !== id ||
      span.part !== id ||
      !(file instanceof Blob) ||
      file.size !== span.length
    )
      throw Error('Invalid or missing Qwen3.6 part ' + id)
    blobs.push(file)
  }
  return {
    rank: start === 0 ? 0 : 1,
    split: start || end,
    fileOffset: manifest.parts[first].offset,
    file: new Blob(blobs),
    context: a.contextTokens,
  }
}

// Fixed Q4 protocol. Echo the session, boundary, context and position on every reply.
function header(ids: number[], split: number, context: number, pos: number) {
  return new Uint8Array(
    Uint32Array.of(0x51333601, ...ids, split, context, pos).buffer,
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

/** Experimental two-owner, greedy CPU inference for one text sequence. */
export async function openQwen36Stage(options: Qwen36Options) {
  const { signal, transport, peer, session, cacheBytes } = options
  signal?.throwIfAborted()
  const { rank, split, fileOffset, file, context } =
    validateQwen36Stage(options)
  const ids = identity(session)
  const response = await fetch(
    new URL('../distributed/kernel.wasm', import.meta.url),
    { signal },
  )
  if (!response.ok) throw Error('Cannot load Qwen3.6 WASM')
  let position = 0,
    used = false,
    closed = false
  const worker = await openQwenWorker({
    openModel: () => file,
    fileOffset,
    rank,
    split,
    cache: cacheBytes,
    mode: 'layers',
    signal,
    wasm: await response.arrayBuffer(),
    async request(data, deadline) {
      if (
        rank ||
        position >= context ||
        new DataView(data.buffer, data.byteOffset).getUint32(0, true) !==
          position
      )
        throw Error('Unexpected Qwen3.6 position')
      const h = header(ids, split, context, position)
      const reply = body(
        h,
        await transport.request(peer, packet(h, data), deadline),
        8192,
      )
      position++
      return reply
    },
  })
  let off: (() => void) | undefined, unwatch: (() => void) | undefined
  function close(reason?: unknown) {
    if (closed) return
    closed = true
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
    unwatch = transport.disconnected((id) => {
      if (id === peer) close(Error('Qwen3.6 peer left'))
    })
    if (rank)
      off = transport.listen(async (sender, frame, abort) => {
        abort.throwIfAborted()
        if (sender !== peer || position >= context || closed)
          throw Error('Unexpected Qwen3.6 peer or position')
        const h = header(ids, split, context, position)
        const payload = body(h, frame, 8208)
        if (new DataView(payload.buffer).getUint32(0, true) !== position)
          throw Error('Wrong Qwen3.6 position')
        const stop = () => close(abort.reason)
        abort.addEventListener('abort', stop, { once: true })
        try {
          const reply = await worker.call<Uint8Array>({ op: 'serve', payload })
          position++
          return packet(h, reply)
        } catch (e) {
          close(e)
          throw e
        } finally {
          abort.removeEventListener('abort', stop)
        }
      })
  } catch (e) {
    close(e)
    throw e
  }
  return {
    close,
    async stats(): Promise<Qwen36Stats> {
      const stats = await worker.call<Qwen36Stats>({ op: 'stats' })
      return { ...stats, requests: position }
    },
    async generate({
      prompt,
      maxTokens,
    }: {
      prompt: readonly number[]
      maxTokens: number
    }): Promise<Qwen36Result> {
      if (
        rank ||
        used ||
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
      used = true
      try {
        const result = await worker.call<Omit<Qwen36Result, 'finishReason'>>({
          op: 'generate',
          input: prompt,
          count: maxTokens,
        })
        const stopped = result.tokens.at(-1) === 248046
        if (stopped) result.tokens.pop()
        return { ...result, finishReason: stopped ? 'stop' : 'length' }
      } catch (e) {
        close(e)
        throw e
      }
    },
  }
}
