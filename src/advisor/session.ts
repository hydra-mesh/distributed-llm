import {
  qwen36Quants,
  qwen36Profile,
  qwen36Memory,
  type Qwen36Quant,
} from './qwen36.ts'
export { qwen36Memory, qwen36Quants, type Qwen36Quant } from './qwen36.ts'
import {
  count,
  estimator,
  name,
  requireProfile,
  type ModelProfile,
} from './memory.ts'
import type { ModelTransfer } from './transfer.ts'

export interface SessionModel extends ModelProfile {
  files: readonly { sha256: string; bytes: number }[]
}
export interface SessionLaptop {
  id: string
  /** Net RAM and free storage after all existing artifacts and host reserves. */
  ramBytes: number
  freeBytes: number
  /** Only verified parts that can be shared with this group. */
  inventory: readonly { sha256: string; parts: readonly number[] | 'all' }[]
  /** Storage-only peers may supply existing parts or hold spare copies. */
  storageOnly?: boolean
  msPerLayer: number
  boundaryMs: number
}
export interface SessionRequest {
  /** Eligible quantizations in explicit host preference order. */
  models: readonly SessionModel[]
  laptops: readonly SessionLaptop[]
  contextTokens: number
  /** Maximum bytes allowed from the internet for one alternative. Default zero. */
  internetBytes?: number
  /** Desired total copies per part, best effort, after required transfers. */
  copies?: number
}
export interface SessionOwner {
  id: string
  start: number
  end: number
  ramBytes: number
  cacheBytes?: number
  parts: number[]
}
type Path = { ms: number; peerBytes: number; owners: SessionOwner[] }
const digest = (s: string) =>
  requireProfile(
    typeof s === 'string' && /^[a-f0-9]{64}$/.test(s),
    'file digest',
  )

function holdings(d: SessionLaptop, sha256: string) {
  const found = new Set<number>()
  for (const entry of d.inventory) {
    digest(entry?.sha256)
    requireProfile(
      entry.parts === 'all' || Array.isArray(entry.parts),
      'inventory',
    )
    if (entry.sha256 !== sha256) continue
    if (entry.parts === 'all') for (let i = 0; i <= 40; i++) found.add(i)
    else for (const i of entry.parts) found.add(count(i, 'part', 0, 40))
  }
  return found
}

/** Ordered subset of laptops. Minimize new peer traffic, then serial step time.
 * Every absent part costs exactly one internet fetch, regardless of placement. */
function place(
  devices: readonly SessionLaptop[],
  range: ReturnType<typeof estimator>,
  sizes: number[],
  have: Set<number>[],
  source: (string | null)[],
  budget?: (
    id: string,
    start: number,
    end: number,
  ) => { ramBytes: number; cacheBytes: number },
) {
  const best = new Map<number, Path>([[0, { ms: 0, peerBytes: 0, owners: [] }]])
  for (const [index, d] of devices.entries()) {
    if (d.storageOnly) continue
    for (const [start, path] of [...best]) {
      let missing = 0,
        peerBytes = path.peerBytes
      const parts: number[] = []
      function add(part: number) {
        parts.push(part)
        if (have[index].has(part)) return
        missing += sizes[part]
        if (source[part] !== null) peerBytes += sizes[part]
      }
      if (start === 0) add(0)
      for (let end = start + 1; end <= 40; end++) {
        add(end)
        const grant = budget?.(d.id, start, end)
        const ramBytes = grant?.ramBytes ?? range(start, end).bytes
        if (missing > d.freeBytes || ramBytes > d.ramBytes) break
        const ms =
          path.ms + (end - start) * d.msPerLayer + (start ? d.boundaryMs : 0)
        requireProfile(Number.isFinite(ms), 'step time')
        const previous = best.get(end)
        if (
          !previous ||
          peerBytes < previous.peerBytes ||
          (peerBytes === previous.peerBytes && ms < previous.ms)
        )
          best.set(end, {
            ms,
            peerBytes,
            owners: [
              ...path.owners,
              {
                id: d.id,
                start,
                end,
                ramBytes,
                ...(grant && { cacheBytes: grant.cacheBytes }),
                parts: [...parts],
              },
            ],
          })
      }
    }
  }
  return best.get(40)
}

function allocate(
  devices: readonly SessionLaptop[],
  sha256: string,
  sizes: number[],
  have: Set<number>[],
  source: (string | null)[],
  owners: SessionOwner[],
  copies: number,
) {
  const storage = devices.map((d, i) => ({
    id: d.id,
    freeBytes: d.freeBytes,
    parts: have[i],
  }))
  const required: ModelTransfer[] = [],
    replicas: ModelTransfer[] = []
  function move(
    target: (typeof storage)[number],
    part: number,
    queue: ModelTransfer[],
  ) {
    const bytes = sizes[part]
    queue.push({ sha256, part, bytes, to: target.id, from: source[part] })
    target.freeBytes -= bytes
    target.parts.add(part)
    if (queue === required) source[part] = target.id
  }
  for (const owner of owners) {
    const target = storage.find((d) => d.id === owner.id)!
    for (const part of owner.parts)
      if (!target.parts.has(part)) move(target, part, required)
  }
  // Prefer adjacent layers, then the most remaining disk. One pass per copy.
  const partCopies = sizes.map(
    (_, p) => storage.filter((d) => d.parts.has(p)).length,
  )
  const boundaries = owners.slice(1).map((o) => o.start + 0.5)
  const nearCut = (part: number) =>
    Math.min(...boundaries.map((b) => Math.abs(b - part)), 42)
  const order = sizes.map((_, p) => p).sort((a, b) => nearCut(a) - nearCut(b))
  for (let n = 2; n <= copies; n++) {
    for (const part of order) {
      const bytes = sizes[part]
      if (partCopies[part] >= n) continue
      const distance = (id: string) => {
        const o = owners.find((x) => x.id === id)
        return o ? Math.max(o.start + 1 - part, part - o.end, 0) : 42
      }
      const target = storage
        .filter((d) => !d.parts.has(part) && d.freeBytes >= bytes)
        .sort(
          (a, b) =>
            distance(a.id) - distance(b.id) || b.freeBytes - a.freeBytes,
        )[0]
      if (target) {
        move(target, part, replicas)
        partCopies[part]++
      }
    }
  }
  return {
    required,
    replicas,
    partCopies,
    remaining: storage.map(({ id, freeBytes }) => ({ id, freeBytes })),
  }
}

/** Pure preflight. No workers, device discovery, network, reservations or eviction. */
export function planSession(r: SessionRequest) {
  return plan(r)
}

/** Runtime-specific alternative to resident placement. Supply net RAM grants
 * after host overhead and the permitted cache within each grant. */
export function planQwen36Session(
  r: Omit<SessionRequest, 'models' | 'laptops'> & {
    quantizations?: readonly Qwen36Quant[]
    laptops: readonly (SessionLaptop & { cacheBytes: number })[]
  },
) {
  count(r.contextTokens, 'Qwen3.6 context', 2, 131072)
  const caches = new Map(
    r.laptops.map((d) => [
      d.id,
      count(d.cacheBytes, 'expert cache', 0, 2 ** 31),
    ]),
  )
  const choices = r.quantizations ?? [qwen36Quants[0]]
  requireProfile(
    Array.isArray(choices) &&
      choices.length > 0 &&
      choices.length <= qwen36Quants.length,
    'quantizations',
  )
  return plan(
    { ...r, models: choices.map((q) => qwen36Profile(q).model) },
    caches,
  )
}

function plan(r: SessionRequest, caches?: Map<string, number>) {
  requireProfile(
    Array.isArray(r?.laptops) && r.laptops.length > 0 && r.laptops.length <= 32,
    'laptops',
  )
  requireProfile(Array.isArray(r.models) && r.models.length > 0, 'models')
  count(r.contextTokens, 'context', 1)
  const limit = count(r.internetBytes ?? 0, 'internet allowance')
  const copies = count(r.copies ?? 1, 'copies', 1, 32)
  const ids = new Set<string>()
  for (const d of r.laptops) {
    requireProfile(
      !ids.has(name(d?.id)) && Array.isArray(d.inventory),
      'device or inventory',
    )
    ids.add(d.id)
    count(d.ramBytes, 'net RAM')
    count(d.freeBytes, 'free storage')
    requireProfile(
      d.storageOnly === undefined || typeof d.storageOnly === 'boolean',
      'storage flag',
    )
    requireProfile(
      Number.isFinite(d.msPerLayer) &&
        d.msPerLayer > 0 &&
        Number.isFinite(d.boundaryMs) &&
        d.boundaryMs >= 0,
      'timings',
    )
  }
  const rejected: {
    modelId: string
    reason: 'context' | 'internet' | 'capacity'
    internetBytes?: number
  }[] = []
  const options = []
  const seen = new Set<string>()
  const candidates: readonly SessionModel[] = r.models
  for (const m of candidates) {
    requireProfile(
      m?.layers === 40 &&
        name(m.id).startsWith('Qwen3.6-35B-A3B-') &&
        m.files?.length === 1 &&
        m.files[0]?.bytes === m.bytes,
      'Qwen3.6 GGUF',
    )
    const sha256 = m.files[0].sha256
    digest(sha256)
    requireProfile(!seen.has(sha256), 'duplicate model')
    seen.add(sha256)
    if (r.contextTokens > m.contextTokens) {
      rejected.push({ modelId: m.id, reason: 'context' })
      continue
    }
    const range = estimator(m, r.contextTokens)
    const sizes = [count(m.sharedBytes, 'shared', 1), ...m.blockBytes]
    const have = r.laptops.map((d) => holdings(d, sha256))
    const source = sizes.map(
      (_, p) => r.laptops.find((_, i) => have[i].has(p))?.id ?? null,
    )
    const internetBytes = sizes.reduce(
      (sum, n, p) => sum + (source[p] === null ? n : 0),
      0,
    )
    if (internetBytes > limit) {
      rejected.push({ modelId: m.id, reason: 'internet', internetBytes })
      continue
    }
    const path = place(
      r.laptops,
      range,
      sizes,
      have,
      source,
      caches
        ? (id, start, end) =>
            qwen36Memory(
              r.contextTokens,
              start,
              end,
              caches.get(id)!,
              m.id.slice('Qwen3.6-35B-A3B-'.length),
            )
        : undefined,
    )
    if (!path) {
      rejected.push({ modelId: m.id, reason: 'capacity', internetBytes })
      continue
    }
    const disk = allocate(
      r.laptops,
      sha256,
      sizes,
      have,
      source,
      path.owners,
      copies,
    )
    options.push({
      kind: 'scenario' as const,
      modelId: m.id,
      sha256,
      contextTokens: r.contextTokens,
      internetBytes,
      peerBytes: path.peerBytes,
      msPerStep: path.ms,
      owners: path.owners,
      ...disk,
    })
  }
  // Prefer no internet. Within each tier keep the host's quality order.
  options.sort(
    (a, b) => Number(a.internetBytes > 0) - Number(b.internetBytes > 0),
  )
  return { options, rejected }
}

export type SessionPlan = ReturnType<typeof planSession>['options'][number]

/** Project disk state for planning a fallback without overwriting the first choice.
 * Re-read actual verified inventories before running either plan. */
export function projectedStorage(
  laptops: readonly SessionLaptop[],
  plan: SessionPlan,
  withReplicas = false,
) {
  return laptops.map((d) => {
    const incoming = [
      ...plan.required,
      ...(withReplicas ? plan.replicas : []),
    ].filter((t) => t.to === d.id)
    const freeBytes = count(
      d.freeBytes - incoming.reduce((s, t) => s + t.bytes, 0),
      'remaining storage',
    )
    return {
      ...d,
      freeBytes,
      inventory: [
        ...d.inventory,
        { sha256: plan.sha256, parts: incoming.map((t) => t.part) },
      ],
    }
  })
}

/** One assignment per participant. Required transfers finish group-wide before
 * optional replicas. Issue replica commands in plan order if they depend on peers. */
export function deviceAssignment(plan: SessionPlan, id: string) {
  const remaining = plan.remaining.find((d) => d.id === name(id))
  requireProfile(remaining, 'participant')
  const owner = plan.owners.find((o) => o.id === id)
  const incoming = (list: ModelTransfer[]) => list.filter((t) => t.to === id)
  return {
    id,
    sha256: plan.sha256,
    modelId: plan.modelId,
    contextTokens: plan.contextTokens,
    owner,
    required: incoming(plan.required),
    replicas: incoming(plan.replicas),
  }
}
export type DeviceAssignment = ReturnType<typeof deviceAssignment>
