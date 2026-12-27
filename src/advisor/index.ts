import { estimateStage, modelDigest } from '../distributed/model.ts'
import {
  count,
  estimator,
  name,
  requireProfile,
  type ModelProfile,
} from './memory.ts'
import { checkDevice, type AdvisorDevice } from './device.ts'
export {
  estimateProfile,
  planProfileRanges,
  type ModelProfile,
} from './memory.ts'
export {
  advisorDevice,
  type AdvisorCapabilities,
  type AdvisorDevice,
} from './device.ts'

/** One calibrated deployment. Include transport and concurrent workloads in rates. */
export interface ProfileSample {
  /** Task-specific score in [0,1] from the same rubric across offers. */
  quality: number
  /** Largest prompt plus output actually processed on this configuration. */
  throughTokens: number
  setupMs: number
  prefillPerSecond: number
  decodePerSecond: number
}

/** Ordered [previousEnd,end) ownership. RAM and GPU margins include temporary allocations. */
export interface ProfileOwner {
  id: string
  end: number
  threads: number
  extraRamBytes: number
  gpu?: {
    /** Bytes of weights/state moved from host to GPU. Charge mirrored copies separately. */
    movedBytes: number
    extraBytes: number
  }
}

interface BaseOffer {
  /** Stable identity of weights, runtime, capacity, owners and configuration. */
  id: string
  owners: readonly ProfileOwner[]
  contextTokens: number
  /** Count the entire rendered prompt using this candidate's tokenizer. */
  promptTokens: number
  /** Additional prompt headroom needed before the next reassessment. */
  growthTokens?: number
  /** Observed transcript token arrival rate for this tokenizer. */
  incomingPerSecond?: number
  sample?: ProfileSample
}

export type ProfileOffer = BaseOffer &
  (
    | { route: 'local'; model: ModelProfile; workers?: number }
    | { route: 'stages'; digest: string }
    | { route: 'scenario'; model: ModelProfile; expertCacheBytes?: number }
  )

export interface ProfileRequest {
  devices: readonly AdvisorDevice[]
  offers: readonly ProfileOffer[]
  outputTokens: number
  minQuality: number
  maxNoteMs: number
  /** Extra time to drain old work on change, beyond setup and full prefill. */
  switchMs?: number
  /** Ignore small improvements while a valid running option exists. */
  minQualityGain?: number
  minSavingMs?: number
  /** Only report a live session. Zero cached tokens unless the prefix is verified. */
  active?: { id: string; cachedTokens: number }
}

export type ProfileBlocker =
  | 'scenario'
  | 'unmeasured'
  | 'coverage'
  | 'quality'
  | 'context'
  | 'deadline'
  | 'backlog'
  | 'jspi'
  | 'missing-device'
  | 'threads'
  | 'ram'
  | 'gpu'
  | 'wasm'

function zero(n: number | undefined) {
  return n === undefined ? 0 : n
}

function rate(
  n: number,
  field: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
) {
  requireProfile(Number.isFinite(n) && n >= min && n <= max, field)
  return n
}

function measurements(s: ProfileSample, context: number) {
  requireProfile(s, 'sample')
  rate(s.quality, 'quality', 0, 1)
  count(s.throughTokens, 'tested context', 1, context)
  rate(s.setupMs, 'setup')
  rate(s.prefillPerSecond, 'prefill rate', Number.MIN_VALUE)
  rate(s.decodePerSecond, 'decode rate', Number.MIN_VALUE)
}

function memory(o: ProfileOffer) {
  if (o.route !== 'scenario')
    requireProfile(!('expertCacheBytes' in o), 'expert paging is scenario only')
  if (o.route === 'stages') {
    requireProfile(o.digest === modelDigest, 'stage model')
    count(o.contextTokens, 'stage context', 1, 32768)
    return {
      modelId: modelDigest,
      layers: 24,
      range(start: number, end: number) {
        const { bytes, weightBytes, kvBytes } = estimateStage(
          { start, end },
          o.contextTokens,
          !start,
        )
        return {
          start,
          end,
          bytes,
          weightBytes,
          kvBytes,
          recurrentBytes: 0,
          pagedBytes: 0,
        }
      },
    }
  }
  requireProfile(o.route === 'local' || o.route === 'scenario', 'route')
  if (o.route === 'local') {
    requireProfile(o.owners.length === 1, 'local owner')
    count(o.contextTokens, 'local context', 128, 262144)
    count(zero(o.workers), 'workers', 0, 16)
    if (o.workers)
      requireProfile(
        o.owners[0]?.threads > 1 && o.owners[0]?.gpu === undefined,
        'CPU workers',
      )
  }
  const range = estimator(
    o.model,
    o.contextTokens,
    o.route === 'scenario' ? o.expertCacheBytes : undefined,
  )
  return { modelId: o.model.id, layers: o.model.layers, range }
}

function costs(
  o: ProfileOffer,
  devices: Map<string, AdvisorDevice>,
  blocks: Set<ProfileBlocker>,
) {
  requireProfile(
    Array.isArray(o.owners) && o.owners.length && o.owners.length <= 32,
    'owners',
  )
  const { modelId, layers, range } = memory(o)
  const used = new Set<string>()
  let start = 0
  const owners = Array.from(o.owners, (p: ProfileOwner) => {
    const owner = name(p?.id)
    requireProfile(!used.has(owner), 'duplicate owner')
    used.add(owner)
    count(p.threads, 'owner threads', 1, 64)
    if (o.route === 'stages')
      requireProfile(p.gpu === undefined && p.threads === 1, 'stage backend')
    const cost = range(start, count(p.end, 'range end', start + 1, layers))
    start = p.end
    const gpu = p.gpu
    const moved =
      gpu === undefined ? 0 : count(gpu?.movedBytes, 'offload', 1, cost.bytes)
    const gpuBytes =
      gpu === undefined
        ? 0
        : count(moved + count(gpu.extraBytes, 'GPU margin'), 'GPU')
    const d = devices.get(owner)
    const host = cost.bytes - moved
    // wllama 4.1.0 uses two 16 MiB rings and a 64-byte header per local RPC worker.
    const workers = o.route === 'local' ? zero(o.workers) : 0
    const rpcBytes = workers * (32 * 2 ** 20 + 64)
    const poolThreads = (workers + 1) * p.threads
    const ramBytes = count(
      host +
        rpcBytes +
        count(p.extraRamBytes, 'RAM margin') +
        (d?.gpu?.unified ? gpuBytes : 0),
      'RAM',
    )
    if (!d) blocks.add('missing-device')
    else {
      if (o.route === 'local' && (o.workers || gpu) && !d.jspi)
        blocks.add('jspi')
      if (
        p.threads > d.threads ||
        (d.poolThreads !== undefined && poolThreads > d.poolThreads)
      )
        blocks.add('threads')
      if (ramBytes > d.ramBytes) blocks.add('ram')
      if (gpuBytes > (d.gpu?.bytes ?? 0)) blocks.add('gpu')
    }
    // Necessary, never sufficient. WASM32 allocations must fit individual heaps too.
    if (o.route === 'local' && host >= (1 + workers) * 2 ** 32)
      blocks.add('wasm')
    return {
      id: owner,
      ...cost,
      ramBytes,
      gpuBytes,
      rpcBytes,
      poolThreads,
      threads: p.threads,
    }
  })
  requireProfile(start === layers, 'incomplete ownership')
  return { modelId, owners }
}

function assess(
  o: ProfileOffer,
  r: ProfileRequest,
  devices: Map<string, AdvisorDevice>,
) {
  const id = name(o?.id)
  const blocks = new Set<ProfileBlocker>()
  if (o.route === 'scenario') blocks.add('scenario')
  const { modelId, owners } = costs(o, devices, blocks)
  count(o.promptTokens, 'prompt', 1)
  const needed = count(
    o.promptTokens + r.outputTokens + count(zero(o.growthTokens), 'growth'),
    'tokens',
  )
  const remainingTokens = o.contextTokens - needed
  if (remainingTokens < 0) blocks.add('context')
  const active = r.active?.id === id
  // generateStages constructs its workers afresh for every request.
  const reuse = active && o.route === 'local'
  const cached =
    active && r.active
      ? count(
          r.active.cachedTokens,
          'cached prefix',
          0,
          reuse ? o.promptTokens : 0,
        )
      : 0
  const prefillTokens = o.promptTokens - cached
  const incoming = rate(zero(o.incomingPerSecond), 'arrival rate')
  const s = o.sample
  let noteMs: number | undefined
  if (s === undefined) blocks.add('unmeasured')
  else {
    measurements(s, o.contextTokens)
    if (s.prefillPerSecond <= incoming) blocks.add('backlog')
    if (s.throughTokens < needed) blocks.add('coverage')
    if (s.quality < r.minQuality) blocks.add('quality')
    noteMs = rate(
      (reuse ? 0 : s.setupMs) +
        (r.active && !active ? zero(r.switchMs) : 0) +
        (1000 * prefillTokens) / s.prefillPerSecond +
        (1000 * r.outputTokens) / s.decodePerSecond,
      'response time',
    )
    if (noteMs > r.maxNoteMs) blocks.add('deadline')
  }
  return {
    id,
    route: o.route,
    modelId,
    owners,
    active,
    remainingTokens,
    prefillTokens,
    noteMs,
    quality: s?.quality,
    blockers: [...blocks],
  }
}

/** All offers in caller order, without choosing a winner or reserving resources. */
export function assessProfiles(request: ProfileRequest) {
  const r = request
  requireProfile(
    Array.isArray(r?.devices) && Array.isArray(r.offers),
    'request',
  )
  count(r.outputTokens, 'output', 1)
  rate(r.minQuality, 'minimum quality', 0, 1)
  rate(r.maxNoteMs, 'deadline')
  rate(zero(r.switchMs), 'switch')
  rate(zero(r.minQualityGain), 'quality hysteresis', 0, 1)
  rate(zero(r.minSavingMs), 'time hysteresis')
  if (r.active !== undefined) {
    name(r.active?.id)
    count(r.active.cachedTokens, 'cached tokens')
  }
  const devices = new Map<string, AdvisorDevice>()
  for (const d of r.devices) {
    checkDevice(d)
    requireProfile(!devices.has(d.id), 'duplicate device')
    devices.set(d.id, d)
  }
  const options = Array.from(r.offers, (o) => assess(o, r, devices))
  requireProfile(
    new Set(options.map((o) => o.id)).size === options.length,
    'duplicate offer',
  )
  return options
}

/** Optional pure recommendation. The host owns reservations and the final decision. */
export function adviseProfiles(r: ProfileRequest) {
  const options = assessProfiles(r)
  const gain = zero(r.minQualityGain)
  const saving = zero(r.minSavingMs)
  const valid = options.filter(
    (o): o is typeof o & { quality: number; noteMs: number } =>
      !o.blockers.length && o.quality !== undefined && o.noteMs !== undefined,
  )
  const incumbent = valid.find((o) => o.active)
  const candidates = valid.filter(
    (o) =>
      !incumbent ||
      o.active ||
      (o.quality > incumbent.quality
        ? o.quality - incumbent.quality >= gain
        : o.quality === incumbent.quality &&
          incumbent.noteMs - o.noteMs > saving),
  )
  candidates.sort(
    (a, b) =>
      b.quality - a.quality ||
      a.noteMs - b.noteMs ||
      a.owners.length - b.owners.length,
  )
  const best = candidates.at(0)
  if (!best) return { action: 'pause', selected: undefined, options } as const
  const action = best.active ? 'keep' : r.active ? 'switch' : 'start'
  return { action, selected: best.id, options } as const
}
export { hybridOptions } from './hybrid.ts'
export * from './session.ts'
