import { createModelStorage, verifyBlob } from '../storage/index.js'
import type { Model } from '../artifact'

export const storage = createModelStorage()
export type Monitor = {
  signal: AbortSignal
  status: (text: string) => void
  progress: (bytes: number) => void
}

/** Use the pinned manifest's public filename, never the private local path. */
export function save(
  model: Model,
  source: Blob | ReadableStream<Uint8Array>,
  monitor: Monitor,
) {
  const segments = model.url.split('/')
  return storage.import(source, {
    filename: segments.at(-1)!,
    model: model.model,
    revision: segments.at(-2),
    quantization: model.quant,
    sha256: model.sha,
    bytes: model.bytes,
    signal: monitor.signal,
    progress: monitor.progress,
  })
}

/** Temporary files bypass OPFS. A cache miss requires a complete verified import. */
export async function acquire(
  model: Model,
  file: File | undefined,
  monitor: Monitor,
) {
  const { signal, status, progress } = monitor
  signal.throwIfAborted()
  if (file) {
    status('Verifying temporary file…')
    if (file.size !== model.bytes)
      throw Error('Model size or SHA-256 mismatch. Choose the exact GGUF.')
    await verifyBlob(file, {
      bytes: model.bytes,
      sha256: model.sha,
      signal,
      progress,
    })
    return { blob: file, source: 'local' as const, release: async () => {} }
  }
  if (!(await storage.capabilities()).available)
    throw Error(
      'Persistent storage is unavailable. Choose a temporary local GGUF.',
    )
  const cached = await storage.stat(model.sha)
  if (cached?.state === 'incomplete')
    throw Error('Incomplete file. Remove the cached model and retry.')
  if (!cached) {
    status('Downloading and verifying…')
    const response = await fetch(model.url, {
      cache: 'no-store',
      credentials: 'omit',
      signal,
    })
    if (!response.ok || !response.body)
      throw Error(
        'Model HTTP ' + response.status + '. Try the local GGUF option.',
      )
    await save(model, response.body, monitor)
  }
  status('Verifying cached model…')
  progress(0)
  const handle = await storage.open(model.sha, {
    signal,
    progress,
    verify: true,
  })
  try {
    return {
      blob: await handle.blob(),
      source: cached ? ('OPFS' as const) : ('network' as const),
      release: () => handle.close(),
    }
  } catch (error) {
    await handle.close()
    throw error
  }
}
