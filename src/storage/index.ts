import { handle } from './handle.ts'
import {
  asStream,
  check,
  checkId,
  checkSize,
  copy,
  digest,
  failure,
  maxReadBytes,
  options,
  verifyBlob,
} from './io.ts'
import {
  StorageError,
  type ArtifactLabels,
  type ModelArtifact,
  type ModelStorage,
} from './types.ts'

export * from './types.ts'
export { verifyBlob } from './io.ts'

const scope = 'hydra-distributed-llm-v2'
const backend = 'opfs'
const labels = [
  'filename',
  'model',
  'revision',
  'quantization',
  'format',
  'relatedIds',
]
const lockName = (id: string) => scope + '/' + id

/** Require both file support and cooperative cross-tab fencing. */
async function directory() {
  if (
    !globalThis.navigator?.storage?.getDirectory ||
    !navigator.locks?.request ||
    !navigator.locks.query ||
    typeof FileSystemFileHandle === 'undefined' ||
    !FileSystemFileHandle.prototype.createWritable
  )
    throw new StorageError(
      'UNSUPPORTED',
      'OPFS writing and Web Locks are required',
    )
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(scope, { create: true })
}

/** Some engines expose the directory even when OPFS writes are unavailable. */
async function probe() {
  const dir = await directory()
  const name = 'probe-' + crypto.randomUUID()
  const f = await dir.getFileHandle(name, { create: true })
  try {
    const writer = await f.createWritable()
    await writer.write('1')
    await writer.close()
    await navigator.locks.query()
    return (await (await f.getFile()).text()) === '1'
  } finally {
    await dir.removeEntry(name)
  }
}

/** Return immediately on contention. Lease lifetime can extend beyond open(). */
async function lease(id: string, mode: LockMode) {
  return new Promise<() => Promise<void>>((resolve, reject) => {
    const request = navigator.locks.request(
      lockName(id),
      { mode, ifAvailable: true },
      (lock) => {
        if (!lock) throw new StorageError('BUSY', 'Artifact in use')
        return new Promise<void>((unlock) =>
          resolve(() => {
            unlock()
            return request.then(() => {})
          }),
        )
      },
    )
    request.catch(reject)
  })
}

/** Project only portable metadata. Never store caller objects, URLs or options. */
function sanitize(input: ArtifactLabels): ArtifactLabels {
  const { filename, model, revision, quantization, format, relatedIds } = input
  check(
    typeof filename === 'string' && !/[\\/]/.test(filename),
    'Expected a logical filename',
  )
  for (const value of [filename, model, revision, quantization, format]) {
    if (value !== undefined)
      check(
        typeof value === 'string' &&
          value.trim().length &&
          value.length <= 256 &&
          !/[:?#\p{Cc}]/u.test(value),
        'Invalid artifact label',
      )
  }
  if (relatedIds !== undefined) {
    check(
      Array.isArray(relatedIds) && relatedIds.length <= 256,
      'Invalid related files',
    )
    for (const id of relatedIds) checkId(id)
  }
  return {
    filename,
    model,
    revision,
    quantization,
    format: format ?? (/\.gguf$/i.test(filename) ? 'gguf' : 'binary'),
    relatedIds: relatedIds && Object.freeze([...relatedIds]),
  }
}

async function file(dir: FileSystemDirectoryHandle, name: string) {
  try {
    return await (await dir.getFileHandle(name)).getFile()
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError')
      return undefined
    throw e
  }
}

/** Treat absent, oversized or corrupted sidecars as interrupted imports. */
async function inspect(dir: FileSystemDirectoryHandle, id: string) {
  const [data, sidecar] = await Promise.all([
    file(dir, id),
    file(dir, id + '.json'),
  ])
  if (!data && !sidecar) return
  const { held } = await navigator.locks.query()
  const activeLeases =
    held?.filter((l) => l.name === lockName(id) && l.mode === 'shared')
      .length ?? 0
  const base = { id, sha256: id, bytes: data?.size ?? 0, backend, activeLeases }
  if (data && sidecar && sidecar.size <= 32768) {
    const json = await sidecar.text()
    try {
      const row = JSON.parse(json)
      if (
        row.id === id &&
        row.sha256 === id &&
        row.bytes === data.size &&
        data.size > 0 &&
        Number.isSafeInteger(row.verifiedAt) &&
        row.verifiedAt > 0
      ) {
        const metadata: ModelArtifact = Object.freeze({
          ...base,
          ...sanitize(row),
          verifiedAt: row.verifiedAt,
          state: 'available',
        })
        return { metadata, data }
      }
    } catch {
      // Preserve the digest so the application can remove the broken entry.
    }
  }
  const metadata: ModelArtifact = Object.freeze({
    ...base,
    filename: id,
    state: 'incomplete',
  })
  return { metadata, data }
}

async function publish(dir: FileSystemDirectoryHandle, row: ModelArtifact) {
  const f = await dir.getFileHandle(row.id + '.json', { create: true })
  const writer = await f.createWritable()
  try {
    await writer.write(JSON.stringify(row))
    await writer.close()
  } catch (e) {
    await writer.abort().catch(() => {})
    throw e
  }
}

/** Create a lazy origin-scoped store. No assets, network or inference on import. */
export function createModelStorage(): ModelStorage {
  return {
    async capabilities() {
      const available = await probe().catch(() => false)
      return {
        backend,
        available,
        maxReadBytes,
        crossTabLeases: available,
        resumableImport: false,
      }
    },
    async *list() {
      try {
        const dir = await directory()
        const ids = new Set<string>()
        for await (const name of dir.keys()) {
          const id = name.replace(/\.json$/, '')
          if (digest.test(id)) ids.add(id)
        }
        for (const id of ids) {
          const row = await inspect(dir, id)
          if (row) yield row.metadata
        }
      } catch (e) {
        throw failure(e)
      }
    },
    async stat(id) {
      checkId(id)
      try {
        return (await inspect(await directory(), id))?.metadata
      } catch (e) {
        throw failure(e)
      }
    },
    async open(id, input = {}) {
      checkId(id)
      options(input, ['verify', 'signal', 'progress'])
      const { signal, progress, verify = true } = input
      check(typeof verify === 'boolean', 'Invalid verify option')
      let release
      try {
        signal?.throwIfAborted()
        const dir = await directory()
        release = await lease(id, 'shared')
        const row = await inspect(dir, id)
        if (!row) throw new StorageError('NOT_FOUND', 'Artifact missing')
        if (!row.data || row.metadata.state !== 'available')
          throw new StorageError('INTEGRITY', 'Incomplete artifact')
        const blob = row.data.slice()
        if (verify)
          await verifyBlob(blob, {
            bytes: blob.size,
            sha256: id,
            signal,
            progress,
          })
        signal?.throwIfAborted()
        const metadata = verify
          ? Object.freeze({ ...row.metadata, verifiedAt: Date.now() })
          : row.metadata
        return handle(blob, metadata, release)
      } catch (e) {
        await release?.()
        throw failure(e, signal)
      }
    },
    async import(source, input) {
      options(input, [...labels, 'bytes', 'sha256', 'signal', 'progress'])
      const attrs = sanitize(input)
      const { bytes, sha256, signal, progress } = input
      checkSize({ bytes, sha256 })
      check(
        source instanceof Blob || sha256 !== undefined,
        'Streams and range providers require sha256',
      )
      let release
      try {
        signal?.throwIfAborted()
        const dir = await directory()
        const id =
          sha256 ?? (await verifyBlob(source as Blob, { bytes, signal }))
        release = await lease(id, 'exclusive')
        signal?.throwIfAborted()
        const validated = { bytes, sha256: id, signal, progress }
        const stream = asStream(source, validated)
        const f = await dir.getFileHandle(id, { create: true })
        await copy(stream, validated, await f.createWritable())
        if ((await f.getFile()).size !== bytes)
          throw new StorageError('INTEGRITY', 'Wrong size after OPFS commit')
        const row: ModelArtifact = Object.freeze({
          ...attrs,
          id,
          sha256: id,
          bytes,
          backend,
          verifiedAt: Date.now(),
          state: 'available',
          activeLeases: 0,
        })
        await publish(dir, row)
        return row
      } catch (e) {
        if (source instanceof ReadableStream && !source.locked)
          void source.cancel().catch(() => {})
        throw failure(e, signal)
      } finally {
        await release?.()
      }
    },
    async remove(id) {
      checkId(id)
      let release
      try {
        const dir = await directory()
        release = await lease(id, 'exclusive')
        for (const name of [id + '.json', id]) {
          try {
            await dir.removeEntry(name)
          } catch (e) {
            if (!(e instanceof DOMException && e.name === 'NotFoundError'))
              throw e
          }
        }
      } catch (e) {
        throw failure(e)
      } finally {
        await release?.()
      }
    },
  }
}
