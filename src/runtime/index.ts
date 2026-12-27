// Device-side entry point. No dependency on a scheduler, profiler, store or room.
export { loadLocal } from '../local/index.ts'
export { generateStages, serveStage } from '../distributed/index.ts'
export * from '../advisor/transfer.ts'
import type { DeviceAssignment } from '../advisor/session.ts'
import {
  executeTransfers,
  type TransferHost,
  type TransferOptions,
} from '../advisor/transfer.ts'
import type { RandomAccessSource } from '../storage/types.ts'

export interface PartManifest {
  sha256: string
  parts: readonly { part: number; offset: number; length: number }[]
  sha256ByPart: readonly string[]
}

/** The host supplies trusted manifests independently of peers, and verifies
 * existing parts before leasing them. Do not treat a received plan as consent. */
function indexParts(manifest: PartManifest, sha256: string) {
  if (
    !/^[a-f0-9]{64}$/.test(sha256) ||
    sha256 !== manifest.sha256 ||
    manifest.sha256ByPart.length !== 41
  )
    throw Error('Wrong Qwen3.6 manifest')
  const sizes = Array<number>(41).fill(0)
  let end = 0
  const spans = manifest.parts.map(({ part, offset, length }) => {
    if (
      !Number.isInteger(part) ||
      part < 0 ||
      part > 40 ||
      offset !== end ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      !Number.isSafeInteger(offset + length)
    )
      throw Error('Invalid part extent')
    const base = sizes[part]
    sizes[part] += length
    end += length
    return { part, offset, length, base }
  })
  for (const [part, n] of sizes.entries())
    if (!n || !/^[a-f0-9]{64}$/.test(manifest.sha256ByPart[part]))
      throw Error('Missing part metadata')
  return { spans, sizes, end }
}

/** Recheck the local grant just before staging. Each call handles one phase. */
export async function prepareDevice(
  assignment: DeviceAssignment,
  phase: 'required' | 'replicas',
  grant: {
    id: string
    freeBytes: number
    ramBytes: number
    manifest: PartManifest
  },
  host: TransferHost,
  options: TransferOptions = {},
) {
  const { sizes } = indexParts(grant.manifest, assignment.sha256)
  const owner = assignment.owner
  if (
    assignment.id !== grant.id ||
    (owner &&
      (owner.id !== grant.id ||
        !Number.isSafeInteger(owner.ramBytes) ||
        owner.ramBytes < 1 ||
        owner.ramBytes > grant.ramBytes)) ||
    !Number.isSafeInteger(grant.ramBytes) ||
    grant.ramBytes < 0 ||
    !Number.isSafeInteger(grant.freeBytes) ||
    grant.freeBytes < 0
  )
    throw Error('Invalid device or RAM grant')
  if (phase !== 'required' && phase !== 'replicas') throw Error('Unknown phase')
  let free = grant.freeBytes
  const transfers = assignment[phase]
  for (const t of transfers) {
    if (
      t.to !== grant.id ||
      t.sha256 !== assignment.sha256 ||
      sizes[t.part] !== t.bytes ||
      (phase === 'required' ? !owner?.parts.includes(t.part) : t.from === null)
    )
      throw Error('Transfer outside assignment')
    free -= t.bytes
    if (free < 0) throw Error('Storage grant exhausted')
  }
  return executeTransfers(transfers, host, options)
}

/** Reconstruct original GGUF offsets from verified, leased part Blobs. A device
 * can read only its active layers, even if it stores extra replicas. */
export function deviceSource(
  assignment: DeviceAssignment,
  manifest: PartManifest,
  verified: ReadonlyMap<number, Blob>,
): RandomAccessSource {
  const { spans, sizes, end } = indexParts(manifest, assignment.sha256)
  const owner = assignment.owner
  if (!owner || owner.id !== assignment.id) throw Error('No active layers')
  const files = new Map<number, Blob>()
  for (const p of owner.parts) {
    const file = verified.get(p)
    if (!file || file.size !== sizes[p])
      throw Error('Missing verified part ' + p)
    files.set(p, file)
  }
  return {
    async read(offset, length, { signal } = {}) {
      signal?.throwIfAborted()
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > end - offset
      )
        throw Error('Invalid read range')
      const chunks: Blob[] = []
      for (const s of spans) {
        if (s.offset >= offset + length) break
        if (s.offset + s.length <= offset) continue
        const file = files.get(s.part)
        if (!file) throw Error('Read outside assignment')
        chunks.push(
          file.slice(
            s.base + Math.max(0, offset - s.offset),
            s.base + Math.min(s.length, offset + length - s.offset),
          ),
        )
      }
      const result = new Uint8Array(await new Blob(chunks).arrayBuffer())
      signal?.throwIfAborted()
      if (result.length !== length) throw Error('Short read')
      return result
    },
  }
}
export * from './qwen36.ts'
export {qwen36Tokenizer} from './tokenizer.ts'
