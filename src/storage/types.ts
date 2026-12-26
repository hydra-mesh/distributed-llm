/** A caller-managed configuration can reference the same physical files as others. */
export interface LogicalModel {
  readonly model: string
  readonly revision: string
  /** GGUF shard order, including a single shard for a monolithic model. */
  readonly ids: readonly string[]
}

export interface ArtifactLabels {
  readonly filename: string
  readonly model?: string
  readonly revision?: string
  readonly quantization?: string
  readonly format?: string
  readonly relatedIds?: readonly string[]
}

export interface ModelArtifact extends ArtifactLabels {
  /** Lowercase SHA-256 of the entire physical file. */
  readonly id: string
  readonly sha256: string
  readonly bytes: number
  readonly backend: string
  /** Availability checks metadata and size. Open verifies the digest by default. */
  readonly state: 'available' | 'incomplete'
  /** Epoch milliseconds at import or explicit verification on this handle. */
  readonly verifiedAt?: number
  /** Snapshot across the storage partition. May change immediately. */
  readonly activeLeases: number
}

export interface ReadOptions {
  readonly signal?: AbortSignal
}

export interface ProgressOptions extends ReadOptions {
  /** Cumulative bytes processed in this pass. */
  readonly progress?: (bytes: number) => void
}

export interface VerificationOptions extends ProgressOptions {
  readonly bytes: number
  readonly sha256?: string
}

export interface ImportOptions extends VerificationOptions, ArtifactLabels {}

export interface OpenOptions extends ProgressOptions {
  /** Use false only for untrusted inspection or independently verified reads. */
  readonly verify?: boolean
}

export interface RandomAccessSource {
  /** Resolve exactly length bytes or reject. */
  read(
    offset: number,
    length: number,
    options?: ReadOptions,
  ): Promise<Uint8Array>
}

export type ModelSource = Blob | ReadableStream<Uint8Array> | RandomAccessSource

export interface ModelArtifactHandle extends RandomAccessSource {
  readonly metadata: ModelArtifact
  /** Fill the full destination, returning its byte length. */
  readInto(
    offset: number,
    target: Uint8Array,
    options?: ReadOptions,
  ): Promise<number>
  /** Stream the indicated range or the entire file. */
  stream(
    options?: ReadOptions & { offset?: number; length?: number },
  ): ReadableStream<Uint8Array>
  /** Borrow the backed blob only for the lifetime of this lease. */
  blob(): Promise<Blob>
  /** Invalidate the handle and release its shared lease. Safe to repeat. */
  close(): Promise<void>
}

export interface StorageCapabilities {
  readonly backend: string
  readonly available: boolean
  readonly crossTabLeases: boolean
  readonly maxReadBytes: number
  readonly resumableImport: boolean
}

export interface ModelStorage {
  /** Probe availability without opening a model. */
  capabilities(): Promise<StorageCapabilities>
  /** Enumerate metadata snapshots, including interrupted entries. */
  list(): AsyncIterable<ModelArtifact>
  /** Missing entries resolve to undefined. */
  stat(id: string): Promise<ModelArtifact | undefined>
  /** Acquire a shared lease before verifying any weights. */
  open(id: string, options?: OpenOptions): Promise<ModelArtifactHandle>
  /** Explicitly persist a physical file. Pin sha256 for streams and range providers. */
  import(source: ModelSource, options: ImportOptions): Promise<ModelArtifact>
  /** Remove a single unleased artifact. Missing files are harmless. */
  remove(id: string): Promise<void>
}

export type StorageErrorCode =
  | 'INVALID'
  | 'UNSUPPORTED'
  | 'INTEGRITY'
  | 'NOT_FOUND'
  | 'BUSY'
  | 'CLOSED'
  | 'QUOTA'
  | 'CANCELLED'
  | 'IO'

/** Typed boundary for storage, caller and provider errors. */
export class StorageError extends Error {
  readonly code: StorageErrorCode
  constructor(code: StorageErrorCode, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'StorageError'
    this.code = code
  }
}
