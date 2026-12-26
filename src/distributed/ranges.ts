import { check } from './endpoint.ts'
import { estimateStage, type Range, StageError } from './model.ts'
import type { RandomAccessSource } from '../storage/types.ts'

/** One authenticated transfer channel, independent of activation messages. */
type RangePort = {
  request(
    topic: string,
    data: Uint8Array,
    options: { target: string; signal?: AbortSignal; timeoutMs: number },
  ): Promise<unknown>
  handleRequest(
    topic: string,
    fn: (event: {
      peerId: string
      data: unknown
      signal: AbortSignal
    }) => Promise<Uint8Array>,
  ): () => void
}
const topic = 'hydra-qwen-range-v1'
const limit = 128 * 1024

/** Allow one peer to read only assigned Qwen tensor spans, never the entire file or other files. */
export function shareStageWeights(
  room: RangePort,
  peer: string,
  range: Range,
  source: Blob | RandomAccessSource,
) {
  const { spans } = estimateStage(range, 1)
  let busy = false
  return room.handleRequest(topic, async ({ peerId, data, signal }) => {
    signal.throwIfAborted()
    check(peerId === peer && data instanceof Uint8Array && data.length === 8)
    const view = new DataView(data.buffer, data.byteOffset, 8)
    const offset = view.getUint32(0, true),
      length = view.getUint32(4, true)
    check(
      length > 0 &&
        length <= limit &&
        spans.some(
          (s) => s.offset <= offset && offset + length <= s.offset + s.bytes,
        ),
    )
    if (busy) throw new StageError('busy', 'One transfer request per service')
    busy = true
    try {
      const bytes =
        source instanceof Blob
          ? new Uint8Array(
              await source.slice(offset, offset + length).arrayBuffer(),
            )
          : await source.read(offset, length, { signal })
      signal.throwIfAborted()
      check(bytes instanceof Uint8Array && bytes.length === length)
      return bytes
    } finally {
      busy = false
    }
  })
}

/** Stream up to one MiB per library read, one 128 KiB fragment at a time. Worker verifies each assembled group. */
export function remoteStageWeights(
  room: RangePort,
  peer: string,
): RandomAccessSource {
  return {
    async read(offset, length, { signal } = {}) {
      check(
        Number.isSafeInteger(offset) &&
          offset >= 0 &&
          Number.isInteger(length) &&
          length > 0 &&
          length <= 2 ** 20 &&
          offset + length <= 491400032,
      )
      const bytes = new Uint8Array(length)
      for (let at = 0; at < length; at += limit) {
        signal?.throwIfAborted()
        const n = Math.min(limit, length - at)
        const data = new Uint8Array(8)
        const view = new DataView(data.buffer)
        view.setUint32(0, offset + at, true)
        view.setUint32(4, n, true)
        const chunk = await room.request(topic, data, {
          target: peer,
          signal,
          timeoutMs: 10000,
        })
        check(chunk instanceof Uint8Array && chunk.length === n)
        bytes.set(chunk, at)
      }
      return bytes
    },
  }
}
