import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectDevice } from '@hydra-mesh/device-profiler'
import {
  advisorDevice,
  estimateProfile,
  planProfileRanges,
  adviseProfiles,
} from '../src/advisor/index.ts'
import { PlacementError } from '../src/placement.ts'
import { estimateStage, modelDigest } from '../src/distributed/model.ts'
import { footprint } from '../src/profile.ts'
import layout from '../lab/layers.json' with { type: 'json' }

function profile(key, interval, kv, recurrent) {
  const { headerBytes, blockBytes, nonBlockBytes } = layout[key]
  const sharedBytes = Object.values(nonBlockBytes).reduce(
    (a, b) => a + b,
    headerBytes,
  )
  return {
    id: key,
    layers: blockBytes.length,
    blockBytes,
    sharedBytes,
    routedExpertBytes: blockBytes.map(() => 0),
    bytes: blockBytes.reduce((a, b) => a + b, sharedBytes),
    contextTokens: interval === 1 ? 32768 : 262144,
    fullAttentionInterval: interval,
    fullAttentionLayers: blockBytes.length / interval,
    kvBytesPerToken: kv,
    recurrentBytesPerLayer: recurrent,
  }
}

const small = profile('q4', 1, 12288, 0)
const hybrid = profile('4b', 4, 32768, 2195456)
const grant = { id: 'a', ramBytes: 8 * 2 ** 30, threads: 4, jspi: true }
const owner = { id: 'a', threads: 2, end: 24, extraRamBytes: 2 ** 27 }
const sample = {
  quality: 0.75,
  throughTokens: 2048,
  setupMs: 1000,
  prefillPerSecond: 100,
  decodePerSecond: 10,
}
const offer = {
  id: 'short',
  route: 'local',
  model: small,
  contextTokens: 2048,
  promptTokens: 1024,
  owners: [owner],
  sample,
}
const longer = {
  ...offer,
  id: 'long',
  model: hybrid,
  contextTokens: 131072,
  owners: [{ ...owner, end: 32 }],
  workers: 2,
  sample: { ...sample, quality: 0.7, throughTokens: 131072 },
}
const request = {
  devices: [grant],
  offers: [offer, longer],
  outputTokens: 24,
  minQuality: 0.5,
  maxNoteMs: 60000,
}
const inspect = (o, devices = [grant]) =>
  adviseProfiles({ ...request, devices, offers: [o] }).options[0]

test('profiler capabilities cap grants conservatively including actual unsupported Node probe', async () => {
  const unsupported = advisorDevice(grant, await detectDevice())
  assert.equal(unsupported.threads, 0)
  assert.deepEqual(inspect(offer, [unsupported]).blockers, ['threads'])
  const capabilities = {
    workerApi: true,
    wasm: { available: true, simd: true, threads: true },
    crossOriginIsolated: true,
    logicalProcessors: { status: 'reported', value: 3 },
    webgpu: {
      status: 'reported',
      value: { shaderF16: true, fallback: false, acceleration: 'unknown' },
    },
  }
  const grantGPU = { ...grant, gpu: { bytes: 1e9, unified: true } }
  assert.deepEqual(advisorDevice(grantGPU, capabilities), {
    ...grantGPU,
    threads: 3,
  })
  assert.equal(
    advisorDevice({ ...grantGPU, jspi: false }, capabilities).gpu,
    undefined,
  )
  capabilities.crossOriginIsolated = false
  capabilities.webgpu.value.acceleration = 'software'
  assert.deepEqual(advisorDevice(grantGPU, capabilities), {
    ...grant,
    threads: 1,
  })
})

test('cross-check pinned FP16 layouts and include recurrent memory', () => {
  for (const model of [small, hybrid]) {
    const file = layout[model.id]
    for (const n of [2048, 16384, model.contextTokens]) {
      const cost = estimateProfile(model, n)
      const ref = footprint(file, n)
      assert.equal(
        cost.bytes,
        ref.layers.reduce((a, b) => a + b, ref.shared + file.headerBytes),
      )
      assert.equal(cost.weightBytes, model.bytes)
      assert.equal(cost.kvBytes, model.kvBytesPerToken * n)
    }
  }
  assert.equal(estimateProfile(hybrid, 131072).recurrentBytes, 50.25 * 2 ** 20)
  assert.equal(estimateProfile(hybrid, 131072).kvBytes, 4 * 2 ** 30)
})

test('growth forces a cold change, expiry of evidence or insufficient deadline pauses AI', () => {
  const active = { id: 'short', cachedTokens: 1000 }
  const before = adviseProfiles({ ...request, active })
  assert.equal(before.action, 'keep')
  assert.equal(before.options[0].prefillTokens, 24)
  assert.equal(before.options[0].noteMs, 2640)
  const next = {
    ...request,
    active,
    switchMs: 150,
    offers: [{ ...offer, growthTokens: 1001 }, longer],
  }
  const after = adviseProfiles(next)
  assert.equal(after.action, 'switch')
  assert.equal(after.selected, 'long')
  assert.equal(after.options[0].remainingTokens, -1)
  assert.equal(after.options[1].prefillTokens, 1024)
  assert.equal(after.options[1].noteMs, 13790)
  assert.deepEqual(after.options[0].blockers, ['context', 'coverage'])
  assert.equal(adviseProfiles({ ...next, maxNoteMs: 13789 }).action, 'pause')
  assert.equal(adviseProfiles({ ...next, devices: [] }).selected, undefined)
  assert.deepEqual(inspect(longer, [{ ...grant, jspi: false }]).blockers, [
    'jspi',
  ])
  assert.deepEqual(inspect({ ...longer, incomingPerSecond: 100 }).blockers, [
    'backlog',
  ])
  assert.deepEqual(inspect({ ...longer, workers: 0 }).blockers, ['wasm'])
  assert.deepEqual(
    inspect({ ...longer, sample, promptTokens: 2500 }).blockers,
    ['coverage'],
  )
  assert.deepEqual(inspect({ ...offer, sample: undefined }).blockers, [
    'unmeasured',
  ])
})

test('local RPC channels and pool width count separately from the per-runtime setting', () => {
  const cost = inspect(longer).owners[0]
  assert.equal(cost.poolThreads, 6)
  assert.equal(cost.rpcBytes, 67108992)
  assert.equal(cost.ramBytes, cost.bytes + owner.extraRamBytes + cost.rpcBytes)
  assert.deepEqual(inspect(longer, [{ ...grant, poolThreads: 5 }]).blockers, [
    'threads',
  ])
  assert.deepEqual(
    inspect(longer, [{ ...grant, poolThreads: 6, ramBytes: cost.ramBytes - 1 }])
      .blockers,
    ['ram'],
  )
  assert.deepEqual(
    inspect(longer, [{ ...grant, poolThreads: 6, ramBytes: cost.ramBytes }])
      .blockers,
    [],
  )
})

test('measured quality, hysteresis, admission margins and deterministic ties', () => {
  const better = { ...offer, id: 'new', sample: { ...sample, quality: 0.78 } }
  const r = {
    ...request,
    offers: [offer, better],
    active: { id: offer.id, cachedTokens: 0 },
  }
  assert.equal(adviseProfiles(r).selected, better.id)
  assert.equal(
    adviseProfiles({ ...r, minQualityGain: 0.05 }).selected,
    offer.id,
  )
  assert.equal(
    adviseProfiles({ ...r, minQualityGain: 0.05, minQuality: 0.77 }).selected,
    better.id,
  )
  const fast = { ...better, sample: { ...sample, prefillPerSecond: 200 } }
  const alternatives = { ...r, offers: [offer, fast] }
  assert.equal(
    adviseProfiles({ ...alternatives, minSavingMs: 4119 }).selected,
    fast.id,
  )
  assert.equal(
    adviseProfiles({ ...alternatives, minSavingMs: 4120 }).selected,
    offer.id,
  )
  const devices = [
    {
      ...grant,
      ramBytes: estimateProfile(small, 2048).bytes + owner.extraRamBytes - 1,
    },
  ]
  assert.deepEqual(inspect(offer, devices).blockers, ['ram'])
  assert.equal(adviseProfiles({ ...request, offers: [] }).action, 'pause')
})

test('unified RAM charged once, discrete VRAM checked separately, software fallback excluded', () => {
  const movedBytes = 1e8,
    extraBytes = 1e7
  const o = {
    ...offer,
    owners: [{ ...owner, gpu: { movedBytes, extraBytes } }],
  }
  const ram = inspect(offer).owners[0].ramBytes
  const d = {
    ...grant,
    ramBytes: ram - movedBytes,
    gpu: { bytes: movedBytes + extraBytes, unified: false },
  }
  assert.deepEqual(inspect(o, [d]).blockers, [])
  assert.deepEqual(inspect(o, [grant]).blockers, ['gpu'])
  d.gpu.unified = true
  assert.deepEqual(inspect(o, [d]).blockers, ['ram'])
  d.ramBytes = ram + extraBytes
  assert.deepEqual(inspect(o, [d]).blockers, [])
  d.gpu.bytes--
  assert.deepEqual(inspect(o, [d]).blockers, ['gpu'])
})

test('real stage estimator, helper loss and no fictitious stage KV reuse', () => {
  const o = {
    id: 'room',
    route: 'stages',
    digest: modelDigest,
    contextTokens: 2048,
    promptTokens: 1024,
    sample,
    owners: [
      { ...owner, end: 10, threads: 1 },
      { ...owner, id: 'b', threads: 1 },
    ],
  }
  const devices = [grant, { ...grant, id: 'b' }]
  const row = inspect(o, devices)
  assert.deepEqual(row.blockers, [])
  assert.equal(
    row.owners[0].bytes,
    estimateStage({ start: 0, end: 10 }, 2048, true).bytes,
  )
  assert.equal(
    row.owners[1].bytes,
    estimateStage({ start: 10, end: 24 }, 2048).bytes,
  )
  assert.deepEqual(inspect(o).blockers, ['missing-device'])
  const r = {
    ...request,
    devices,
    offers: [o],
    active: { id: 'room', cachedTokens: 0 },
  }
  assert.equal(adviseProfiles(r).options[0].noteMs, row.noteMs)
  assert.throws(
    () => adviseProfiles({ ...r, active: { id: 'room', cachedTokens: 1 } }),
    PlacementError,
  )
  assert.throws(() => inspect({ ...o, digest: 'wrong' }), PlacementError)
})

test('invalid inputs never mutate the prior working configuration', () => {
  const original = structuredClone(request)
  for (const n of [
    null,
    NaN,
    -1,
    Infinity,
    0.5,
    '1',
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => inspect({ ...offer, promptTokens: n }), PlacementError)
    assert.throws(() => inspect({ ...offer, growthTokens: n }), PlacementError)
    assert.throws(
      () => estimateProfile({ ...small, bytes: n }, 128),
      PlacementError,
    )
    assert.throws(
      () => inspect({ ...offer, owners: [{ ...owner, threads: n }] }),
      PlacementError,
    )
  }
  assert.throws(
    () => estimateProfile({ ...small, blockBytes: Array(24) }, 128),
    PlacementError,
  )
  assert.throws(
    () => estimateProfile({ ...small, layers: 23 }, 128),
    PlacementError,
  )
  assert.throws(
    () => inspect({ ...offer, expertCacheBytes: 1 }),
    PlacementError,
  )
  assert.throws(
    () => inspect({ ...offer, owners: [{ ...owner, end: 23 }] }),
    PlacementError,
  )
  assert.throws(
    () => adviseProfiles({ ...request, offers: [offer, offer] }),
    PlacementError,
  )
  assert.throws(
    () => adviseProfiles({ ...request, devices: [grant, grant] }),
    PlacementError,
  )
  assert.equal(adviseProfiles(request).action, 'start')
  assert.deepEqual(request, original)
})

test('all catalog layouts, changing room budgets and bounded MoE cache', async () => {
  const { default: models } = await import('../lab/catalog/models.json', {
    with: { type: 'json' },
  })
  for (const model of models) {
    const c = estimateProfile(model, model.contextTokens)
    assert.equal(c.weightBytes, model.bytes)
    assert.equal(c.kvBytes, model.kvBytesPerToken * model.contextTokens)
    assert.equal(c.bytes, model.bytes + c.kvBytes + c.recurrentBytes)
    assert.throws(
      () => estimateProfile(model, model.contextTokens + 1),
      PlacementError,
    )
  }
  const get = (quant) =>
    models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-' + quant)
  const q4 = get('Q4_K_M'),
    q5 = get('Q5_K_M'),
    q6 = get('Q6_K')
  const d = [16, 12, 10].map((n, i) => ({
    id: String(i),
    budget: n * 1e9,
    reserve: 2e9,
    msPerLayer: i + 1,
    boundaryMs: 4,
  }))
  assert.equal(estimateProfile(q4, 131072).bytes, 24884747232)
  assert.equal(estimateProfile(q4, 131072, 2 ** 30).bytes, 6389963744)
  assert.deepEqual(
    planProfileRanges(q6, 98304, d).owners.map((o) => o.end),
    [17, 30, 40],
  )
  assert.throws(() => planProfileRanges(q6, 131072, d), /Insufficient/)
  const q5Plan = planProfileRanges(q5, 131072, d)
  assert.deepEqual(
    q5Plan.owners.map((o) => o.end),
    [18, 32, 40],
  )
  assert.throws(() => planProfileRanges(q5, 131072, d.slice(1)), /Insufficient/)
  const devices = d.map(({ id, budget }) => ({
    id,
    ramBytes: budget,
    threads: 2,
  }))
  const candidate = {
    ...longer,
    model: q5,
    route: 'scenario',
    owners: q5Plan.owners.map(({ id, end }) => ({
      id,
      end,
      threads: 2,
      extraRamBytes: 2e9,
    })),
  }
  const a = adviseProfiles({ ...request, devices, offers: [candidate] })
  assert.equal(a.action, 'pause')
  assert.deepEqual(a.options[0].blockers, ['scenario'])
  assert.deepEqual(
    a.options[0].owners.map((o) => o.ramBytes),
    q5Plan.owners.map((o) => o.reservedTotalBytes),
  )
})

const seed = Number(process.env.SEED ?? 8789)
test('MoE ranges vs all two-peer cuts, seed ' + seed, () => {
  let state = seed
  const rand = (n) =>
    (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n
  for (let trial = 0; trial < Number(process.env.CASES ?? 1000); trial++) {
    const n = 2 * (1 + rand(6)),
      sharedBytes = rand(50)
    const blockBytes = Array.from({ length: n }, () => 1 + rand(50))
    const routedExpertBytes = blockBytes.map((size) => rand(size + 1))
    const model = {
      id: 'mock',
      sharedBytes,
      layers: n,
      bytes: blockBytes.reduce((a, b) => a + b, sharedBytes),
      blockBytes,
      routedExpertBytes,
      contextTokens: 128,
      fullAttentionInterval: 2,
      fullAttentionLayers: n / 2,
      kvBytesPerToken: n,
      recurrentBytesPerLayer: 3,
    }
    const cache = rand(120),
      ctx = 1 + rand(15)
    const devices = ['a', 'b'].map((id) => ({
      id,
      budget: rand(500),
      reserve: rand(45),
      msPerLayer: 1 + rand(7),
      boundaryMs: rand(9),
    }))
    const bytes = (start, end) => {
      let sum = start ? 0 : sharedBytes,
        e = 0
      for (let i = start; i < end; i++) {
        sum += blockBytes[i] + (i % 2 ? ctx * 2 : 3)
        e += routedExpertBytes[i]
      }
      return sum - Math.max(0, e - cache)
    }
    const [a, b] = devices
    const times = []
    for (let k = 1; k <= n; k++) {
      if (bytes(0, k) + a.reserve > a.budget) continue
      if (k < n && bytes(k, n) + b.reserve > b.budget) continue
      times.push(
        a.msPerLayer * k + b.msPerLayer * (n - k) + (k < n ? b.boundaryMs : 0),
      )
    }
    if (!times.length)
      assert.throws(
        () => planProfileRanges(model, ctx, devices, cache),
        /Insufficient/,
      )
    else {
      const plan = planProfileRanges(model, ctx, devices, cache)
      assert.equal(plan.msPerStep, Math.min(...times))
      for (const row of plan.owners)
        assert.equal(row.bytes, bytes(row.start, row.end))
    }
  }
})
