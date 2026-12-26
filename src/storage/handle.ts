import { blockSize, check, failure, maxReadBytes, options } from './io.ts'
import {
  StorageError,
  type ModelArtifact,
  type ModelArtifactHandle,
  type ReadOptions,
} from './types.ts'

/** Enforce exact ranges with no clamping at EOF. */
function range(size: number, offset: number, length: number) {
  check(Number.isSafeInteger(offset) && offset >= 0, 'Invalid offset')
  check(
    Number.isSafeInteger(length) && length >= 0 && length <= size - offset,
    'Invalid length',
  )
}

/** Keep all methods tied to one shared lease, including pending stream pulls. */
export function handle(
  blob: Blob,
  metadata: ModelArtifact,
  release: () => Promise<void>,
): ModelArtifactHandle {
  let closing: Promise<void> | undefined
  function active() {
    if (closing) throw new StorageError('CLOSED', 'Artifact handle closed')
  }
  async function read(offset: number, length: number, input: ReadOptions = {}) {
    active()
    options(input, ['signal'])
    range(blob.size, offset, length)
    check(length <= maxReadBytes, 'Use stream for ranges over 16 MiB')
    const { signal } = input
    try {
      signal?.throwIfAborted()
      const buffer = await blob.slice(offset, offset + length).arrayBuffer()
      signal?.throwIfAborted()
      active()
      if (buffer.byteLength !== length)
        throw new StorageError('INTEGRITY', 'Short read')
      return new Uint8Array(buffer)
    } catch (e) {
      throw failure(e, signal)
    }
  }
  return {
    metadata,
    read,
    async readInto(offset, target, input) {
      check(target instanceof Uint8Array, 'Expected Uint8Array destination')
      const bytes = await read(offset, target.length, input)
      active()
      try {
        target.set(bytes)
      } catch (e) {
        throw new StorageError('INVALID', 'Destination became unavailable', e)
      }
      return bytes.length
    },
    stream(input = {}) {
      active()
      options(input, ['offset', 'length', 'signal'])
      let { offset = 0 } = input
      range(blob.size, offset, 0)
      let { length = blob.size - offset } = input
      const { signal } = input
      range(blob.size, offset, length)
      return new ReadableStream(
        {
          async pull(controller) {
            const n = Math.min(blockSize, length)
            const chunk = await read(offset, n, { signal })
            active()
            if (n) controller.enqueue(chunk)
            offset += n
            length -= n
            if (!length) controller.close()
          },
        },
        { highWaterMark: 0 },
      )
    },
    async blob() {
      active()
      return blob
    },
    close() {
      return (closing ??= release())
    },
  }
}
