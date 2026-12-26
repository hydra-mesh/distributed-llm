import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  StorageError,
  type ModelSource,
  type VerificationOptions,
} from './types.ts'

export const maxReadBytes = 16 * 1024 * 1024
export const blockSize = 1024 * 1024
export const digest = /^[a-f0-9]{64}$/

/** Translate DOM and source failures to the public error vocabulary. */
export function failure(e: unknown, signal?: AbortSignal): StorageError {
  if (signal?.aborted)
    return new StorageError('CANCELLED', 'Storage operation cancelled', e)
  if (e instanceof StorageError) return e
  if (e instanceof DOMException) {
    switch (e.name) {
      case 'QuotaExceededError':
        return new StorageError('QUOTA', 'Insufficient storage quota', e)
      case 'NotFoundError':
        return new StorageError('NOT_FOUND', 'Artifact unavailable', e)
      case 'NoModificationAllowedError':
        return new StorageError('BUSY', 'File locked', e)
      case 'SecurityError':
      case 'NotAllowedError':
        return new StorageError('UNSUPPORTED', 'Storage access denied', e)
    }
  }
  return new StorageError('IO', 'Model storage I/O failed', e)
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new StorageError('INVALID', message)
}

export function checkId(id: string) {
  check(
    typeof id === 'string' && digest.test(id),
    'Expected a lowercase SHA-256 identifier',
  )
}

/** Reject unsupported options instead of ignoring them. */
export function options(input: object, allowed: string[]) {
  check(
    input && typeof input === 'object' && !Array.isArray(input),
    'Expected options',
  )
  for (const key of Object.keys(input))
    check(allowed.includes(key), 'Unknown option: ' + key)
  if ('signal' in input && input.signal !== undefined)
    check(input.signal instanceof AbortSignal, 'Invalid signal')
  if ('progress' in input && input.progress !== undefined)
    check(typeof input.progress === 'function', 'Invalid progress callback')
}

export function checkSize({ bytes, sha256 }: VerificationOptions) {
  check(
    Number.isSafeInteger(bytes) && bytes > 0,
    'Expected positive byte length',
  )
  if (sha256 !== undefined) checkId(sha256)
}

/** Bound provider requests, deferring reads until the writer has capacity. */
export function asStream(
  source: ModelSource,
  { bytes, signal }: VerificationOptions,
): ReadableStream<Uint8Array> {
  if (source instanceof Blob) {
    if (source.size !== bytes)
      throw new StorageError('INTEGRITY', 'Blob size mismatch')
    return source.stream()
  }
  if (source instanceof ReadableStream) {
    check(!source.locked, 'Source stream is locked')
    return source
  }
  check(
    source && typeof source.read === 'function',
    'Expected a Blob, byte stream or range provider',
  )
  let offset = 0
  return new ReadableStream(
    {
      async pull(controller) {
        const length = Math.min(blockSize, bytes - offset)
        const chunk = await source.read(offset, length, { signal })
        if (!(chunk instanceof Uint8Array) || chunk.length !== length)
          throw new StorageError('INTEGRITY', 'Wrong range length')
        controller.enqueue(chunk)
        offset += length
        if (offset === bytes) controller.close()
      },
    },
    { highWaterMark: 0 },
  )
}

/** Seal a transactional writer only after validating the exact stream. */
export async function copy(
  stream: ReadableStream<Uint8Array>,
  { bytes, sha256: expected, signal, progress }: VerificationOptions,
  output?: FileSystemWritableFileStream,
): Promise<string> {
  const hash = sha256.create()
  // Coalesce small network chunks into bounded writes. No staging for verification.
  const block = output ? new Uint8Array(blockSize) : undefined
  let filled = 0
  let written = 0
  try {
    await stream.pipeTo(
      new WritableStream({
        async write(chunk) {
          check(chunk instanceof Uint8Array, 'Expected byte chunks')
          written += chunk.byteLength
          if (written > bytes)
            throw new StorageError('INTEGRITY', 'Oversized artifact')
          if (block && output) {
            for (let offset = 0; offset < chunk.length;) {
              signal?.throwIfAborted()
              const n = Math.min(chunk.length - offset, block.length - filled)
              block.set(chunk.subarray(offset, offset + n), filled)
              filled += n
              offset += n
              if (filled === block.length) {
                hash.update(block)
                await output.write(block)
                filled = 0
              }
            }
          } else hash.update(chunk)
          progress?.(written)
        },
      }),
      { signal, preventCancel: true },
    )
    if (filled && block && output) {
      // WebKit 27.2 persisted the entire backing buffer for a shorter subarray.
      const tail = block.slice(0, filled)
      hash.update(tail)
      await output.write(tail)
    }
    signal?.throwIfAborted()
    const id = bytesToHex(hash.digest())
    if (written !== bytes || (expected && id !== expected))
      throw new StorageError('INTEGRITY', 'Size or SHA-256 mismatch')
    await output?.close()
    return id
  } catch (e) {
    // A provider that hangs during cancellation must not pin the write lease.
    void stream.cancel().catch(() => {})
    await output?.abort().catch(() => {})
    throw failure(e, signal)
  } finally {
    hash.destroy()
  }
}

/** Check a temporary file without storing it. Returns its lowercase digest. */
export async function verifyBlob(
  blob: Blob,
  input: VerificationOptions,
): Promise<string> {
  options(input, ['bytes', 'sha256', 'signal', 'progress'])
  checkSize(input)
  check(blob instanceof Blob, 'Expected a Blob')
  return copy(asStream(blob, input), input)
}
