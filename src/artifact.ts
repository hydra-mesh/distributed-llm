import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import models from './models.json'
export type Model = (typeof models)[number]
export type ArtifactProvider = (
  model: Model,
  options: { cold: boolean; file?: File; progress: (percent: number) => void },
) => Promise<{ file: File; source: string }>

/** Stream one pinned object to origin-private storage. Verify every open, including local files. */
export const acquire: ArtifactProvider = async (
  model,
  { cold, file, progress },
) => {
  const hash = sha256.create()
  let count = 0,
    last = -1
  const check = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      count += chunk.length
      if (count > model.bytes) throw Error('Oversized model')
      hash.update(chunk)
      const percent = Math.floor((100 * count) / model.bytes)
      if (last !== percent) progress((last = percent))
      controller.enqueue(chunk)
    },
    flush() {
      if (count !== model.bytes || bytesToHex(hash.digest()) !== model.sha)
        throw Error(
          'Model size or SHA-256 mismatch. Choose the exact GGUF or force a fresh download.',
        )
    },
  })
  if (file) {
    await file.stream().pipeThrough(check).pipeTo(new WritableStream())
    return { file, source: 'local' }
  }
  if(!navigator.storage?.getDirectory||typeof FileSystemFileHandle==='undefined'||!FileSystemFileHandle.prototype.createWritable)
    throw Error('OPFS writing unavailable. Use the local GGUF option.')
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle('hydra-llm-v1', { create: true })
  const handle = await dir.getFileHandle(model.sha, { create: true })
  const cached = await handle.getFile()
  if (!cold && cached.size === model.bytes) {
    await cached.stream().pipeThrough(check).pipeTo(new WritableStream())
    return { file: cached, source: 'OPFS' }
  }
  const res = await fetch(model.url, { cache: 'no-store', credentials: 'omit' })
  if (!res.ok || !res.body)
    throw Error('Model HTTP ' + res.status + '. Try the local GGUF option.')
  await res.body.pipeThrough(check).pipeTo(await handle.createWritable())
  return { file: await handle.getFile(), source: 'network' }
}
