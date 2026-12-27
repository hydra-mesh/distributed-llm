/** sha256 identifies the entire GGUF. Offsets below are relative to the logical part. */
export type ModelTransfer = Readonly<{
  sha256: string
  part: number
  bytes: number
  to: string
  /** A peer identifier or null for a host-approved internet source. */
  from: string | null
}>

export interface TransferStage {
  write(offset: number, data: Uint8Array, signal: AbortSignal): Promise<void>
  /** Validate against trusted, part-specific integrity metadata before publishing. */
  verify(signal: AbortSignal): Promise<boolean>
  /** Publish atomically. Reject only if the part was not published. */
  commit(signal: AbortSignal): Promise<void>
  /** Discard unpublished bytes. Must still work after cancellation. */
  abort(reason: unknown): Promise<void>
}

export interface TransferHost {
  read(
    transfer: ModelTransfer,
    offset: number,
    length: number,
    signal: AbortSignal,
  ): Promise<Uint8Array>
  stage(transfer: ModelTransfer, signal: AbortSignal): Promise<TransferStage>
}

export interface TransferOptions {
  signal?: AbortSignal
  chunkBytes?: number
  /** Disabled unless explicitly granted for this batch. */
  allowInternet?: boolean
}

function device(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0
}

/** Copy in plan order. On failure retain earlier commits and stop before the next part.
 * The application owns the source, trust policy, storage reservation and cancellation of I/O.
 */
export async function executeTransfers(
  transfers: readonly ModelTransfer[],
  host: TransferHost,
  options: TransferOptions = {},
) {
  const { signal = new AbortController().signal, chunkBytes = 65536 } = options
  signal.throwIfAborted()
  if (
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes < 1 ||
    chunkBytes > 1048576
  )
    throw new RangeError('Invalid transfer chunk size')
  // Validate and snapshot the complete batch before the first side effect.
  const destinations = new Set<string>()
  const sizes = new Map<string, number>()
  const plan = Array.from(transfers, ({ sha256, part, bytes, to, from }) => {
    if (
      typeof sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      !Number.isSafeInteger(part) ||
      part < 0 ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      !device(to) ||
      (from !== null && !device(from)) ||
      from === to
    )
      throw new TypeError('Invalid model transfer')
    if (from === null && options.allowInternet !== true)
      throw new Error('Internet transfer not permitted')
    const key = sha256 + ':' + part
    const target = key + ':' + to
    if (
      destinations.has(target) ||
      (sizes.has(key) && sizes.get(key) !== bytes)
    )
      throw new Error('Duplicate destination or inconsistent part size')
    sizes.set(key, bytes)
    destinations.add(target)
    return Object.freeze({ sha256, part, bytes, to, from })
  })

  for (const transfer of plan) {
    signal.throwIfAborted()
    const stage = await host.stage(transfer, signal)
    try {
      for (let offset = 0; offset < transfer.bytes;) {
        signal.throwIfAborted()
        const length = Math.min(chunkBytes, transfer.bytes - offset)
        const data = await host.read(transfer, offset, length, signal)
        signal.throwIfAborted()
        if (!(data instanceof Uint8Array) || data.byteLength !== length)
          throw new Error('Incorrect transfer chunk length')
        await stage.write(offset, data, signal)
        offset += length
      }
      signal.throwIfAborted()
      if ((await stage.verify(signal)) !== true)
        throw new Error('Model part verification failed')
      signal.throwIfAborted()
      await stage.commit(signal)
    } catch (reason) {
      try {
        await stage.abort(reason)
      } catch (cleanup) {
        throw new AggregateError(
          [reason, cleanup],
          'Transfer and cleanup failed',
        )
      }
      throw reason
    }
  }
  return plan
}
