export function openQwenWorker(options: {
  signal?: AbortSignal
  openModel: () => Blob
  quant: string
  fileOffset: number
  split: number
  start: number
  end: number
  context: number
  onToken?: (id: number) => void
  mode: 'layers' | 'adaptive'
  chooseBanks?: (pos: number, deadline: AbortSignal) => Promise<number>
  rank: number
  cache: number
  wasm: ArrayBuffer
  request: (frame: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>
}): Promise<{
  call<T>(data: object): Promise<T>
  close(reason?: unknown): void
}>
