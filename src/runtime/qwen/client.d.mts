export function openQwenWorker(options: {
  signal?: AbortSignal
  openModel: () => Blob
  fileOffset: number
  split: number
  mode: 'layers'
  rank: number
  cache: number
  wasm: ArrayBuffer
  request: (frame: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>
}): Promise<{
  call<T>(data: object): Promise<T>
  close(reason?: unknown): void
}>
