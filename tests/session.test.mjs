import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  planSession,
  deviceAssignment,
  projectedStorage,
} from '../src/advisor/index.ts'
import { prepareDevice, deviceSource } from '../src/runtime/index.ts'
import models from '../lab/catalog/models.json' with { type: 'json' }
import manifest from '../lab/moe/parts-q4.json' with { type: 'json' }
const model = (q) => models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-' + q)
const q4 = model('Q4_K_M'),
  q5 = model('Q5_K_M')
const sha256 = manifest.sha256
const laptop = (id, ramBytes, freeBytes, parts = []) => ({
  id,
  ramBytes,
  freeBytes,
  msPerLayer: 1,
  boundaryMs: 2,
  inventory: [{ sha256, parts }],
})
const session = (laptops, more = {}) =>
  planSession({ laptops, models: [q4], contextTokens: 131072, ...more })

test('inventory can supply a whole session offline, including from storage-only participants', () => {
  const laptops = [
    laptop(
      'A',
      13e9,
      0,
      Array.from({ length: 21 }, (_, i) => i),
    ),
    laptop('B', 13e9, 12e9),
    { ...laptop('C', 0, 0, 'all'), storageOnly: true },
  ]
  const {
    options: [plan],
    rejected,
  } = session(laptops, { models: [q5, q4] })
  assert.equal(rejected[0].reason, 'internet')
  assert.equal(plan.internetBytes, 0)
  assert.equal(plan.owners.length, 2)
  assert.equal(plan.owners[0].end, 20)
  assert.equal(plan.required.length, 20)
  assert.ok(plan.required.every((t) => t.from === 'C' && t.to === 'B'))
  assert.equal(
    plan.peerBytes,
    q4.blockBytes.slice(20).reduce((a, b) => a + b),
  )
  assert.equal(deviceAssignment(plan, 'C').owner, undefined)
  assert.throws(() => deviceAssignment(plan, 'missing'))
  const ready = projectedStorage(laptops, plan)
  assert.equal(session(ready).options[0].required.length, 0)
  assert.equal(laptops[1].freeBytes, 12e9)
  assert.equal(
    session(laptops, { models: [q5, q4], internetBytes: 30e9 }).options[0]
      .sha256,
    sha256,
  )
})

test('new group downloads one copy then sends optional replicas by peer, respecting limited disk', () => {
  const laptops = [laptop('A', 13e9, 14e9), laptop('B', 13e9, 12e9)]
  assert.equal(session(laptops).options.length, 0)
  assert.equal(
    session(laptops, { internetBytes: q4.bytes - 1 }).options.length,
    0,
  )
  const plan = session(laptops, { internetBytes: q4.bytes, copies: 2 })
    .options[0]
  assert.equal(plan.internetBytes, q4.bytes)
  assert.equal(plan.required.length, 41)
  assert.ok(plan.required.every((t) => t.from === null))
  assert.ok(plan.replicas.length > 0 && plan.replicas.length < 41)
  assert.ok(plan.replicas.every((t) => t.from !== null && t.to !== t.from))
  assert.ok(plan.remaining.every((d) => d.freeBytes >= 0))
  const remaining = projectedStorage(laptops, plan, true)
  assert.deepEqual(
    remaining.map((d) => d.freeBytes),
    plan.remaining.map((d) => d.freeBytes),
  )
  assert.equal(
    session(remaining, { models: [q5], internetBytes: q5.bytes }).rejected[0]
      .reason,
    'capacity',
  )
  const full = session(
    laptops.map((d) => ({ ...d, freeBytes: q4.bytes })),
    { internetBytes: q4.bytes, copies: 2 },
  ).options[0]
  assert.ok(full.partCopies.every((n) => n === 2))
  assert.equal(
    full.replicas.reduce((s, t) => s + t.bytes, 0),
    q4.bytes,
  )
})

test('partial inventory only downloads the absent part and rejects stale grants before I/O', async () => {
  const parts = Array.from({ length: 41 }, (_, i) => i).filter((i) => i !== 7)
  const bytes = q4.blockBytes[6]
  const d = laptop('A', 25e9, bytes, parts)
  const plan = session([d], { internetBytes: bytes }).options[0]
  assert.equal(plan.internetBytes, bytes)
  const a = deviceAssignment(plan, 'A')
  assert.deepEqual(a.required, [
    { sha256, part: 7, to: 'A', from: null, bytes },
  ])
  const grant = { ...d, manifest }
  await assert.rejects(prepareDevice(a, 'required', grant, {}), /Internet/)
  await assert.rejects(
    prepareDevice(a, 'required', { ...grant, freeBytes: bytes - 1 }, {}),
    /Storage/,
  )
  await assert.rejects(
    prepareDevice(a, 'required', { ...grant, ramBytes: 0 }, {}),
    /RAM/,
  )
  await assert.rejects(
    prepareDevice(a, 'required', { ...grant, id: 'B' }, {}),
    /device/,
  )
  await assert.rejects(
    prepareDevice(
      { ...a, required: [{ ...a.required[0], bytes: 1 }] },
      'required',
      grant,
      {},
    ),
    /outside/,
  )
  assert.equal(
    session([{ ...d, freeBytes: bytes - 1 }], { internetBytes: bytes }).options
      .length,
    0,
  )
  assert.throws(() => session([d, d]))
  assert.throws(() => session([laptop('X', 1, 1, [41])]))
})

test('device reads leased shards in GGUF order and cannot cross its active boundary', async () => {
  const laptops = [laptop('A', 13e9, 0, 'all'), laptop('B', 13e9, 0, 'all')]
  const plan = session(laptops).options[0]
  const a = deviceAssignment(plan, 'A')
  const files = new Map(
    Array.from({ length: 41 }, (_, p) => [p, new Blob([Uint8Array.of(p, p)])]),
  )
  const parts = [
    { offset: 0, length: 1, part: 0 },
    { offset: 1, length: 2, part: 1 },
    { offset: 3, length: 1, part: 0 },
    ...Array.from({ length: 39 }, (_, i) => ({
      offset: 4 + 2 * i,
      length: 2,
      part: i + 2,
    })),
  ]
  const mini = { ...manifest, parts }
  const source = deviceSource(a, mini, files)
  assert.deepEqual(await source.read(0, 5), Uint8Array.of(0, 1, 1, 0, 2))
  await assert.rejects(source.read((a.owner.end + 1) * 2 - 1, 2), /outside/)
  await assert.rejects(source.read(0, 1, { signal: AbortSignal.abort() }))
  assert.throws(() => deviceSource(a, mini, new Map()))
  assert.throws(() =>
    deviceSource(a, { ...mini, sha256: 'f'.repeat(64) }, files),
  )
})

test('cross-quant switch can be pre-staged without charging an already available file', () => {
  const laptops = [laptop('A', 32e9, q5.bytes, 'all')]
  const primary = session(laptops, { models: [q5], internetBytes: q5.bytes })
    .options[0]
  const projected = projectedStorage(laptops, primary)
  assert.equal(projected[0].freeBytes, 0)
  projected[0].ramBytes = 25e9
  const next = session(projected, { models: [q5, q4] })
  assert.deepEqual(next.rejected, [
    { reason: 'capacity', modelId: q5.id, internetBytes: 0 },
  ])
  assert.equal(next.options[0].sha256, sha256)
  assert.equal(next.options[0].required.length, 0)
})

test('cold starts respect the host preference within a download budget', () => {
  const devices = [laptop('A', 32e9, 40e9)]
  const both = session(devices, { models: [q5, q4], internetBytes: q5.bytes })
  assert.deepEqual(
    both.options.map((o) => o.modelId),
    [q5.id, q4.id],
  )
  assert.equal(
    session(devices, { models: [q5, q4], internetBytes: q4.bytes }).options[0]
      .modelId,
    q4.id,
  )
})

test('published layer transfer was authorized by the scheduler plan and read back with its trusted digest', async () => {
  const { default: result } = await import('../lab/sharing/full.json', {
    with: { type: 'json' },
  })
  assert.equal(result.planner, 'planSession+deviceAssignment+prepareDevice')
  assert.equal(result.source.bytes, q4.blockBytes[0])
  assert.equal(result.readback, manifest.sha256ByPart[1])
  assert.equal(result.range.model, manifest.sha256)
})

test('two actual Q4 workers get disjoint shards matching the initial assignment', async () => {
  const { readFile } = await import('node:fs/promises')
  const result = JSON.parse(
    await readFile(
      new URL('../lab/moe/results/shards.jsonl', import.meta.url),
      'utf8',
    ),
  )
  const plan = session(
    [
      laptop('A', 14e9, q4.bytes),
      { ...laptop('B', 10e9, q4.bytes), msPerLayer: 2 },
    ],
    { internetBytes: q4.bytes, contextTokens: 512 },
  ).options[0]
  assert.equal(result.sha256, sha256)
  assert.equal(result.matched, true)
  assert.deepEqual(result.tokens, [220, 20, 11, 220, 21, 11])
  let offset = 0
  for (const [i, d] of plan.owners.entries()) {
    const bytes = manifest.parts
      .filter((s) => d.parts.includes(s.part))
      .reduce((sum, s) => sum + s.length, 0)
    assert.deepEqual(result.owners[i].shard, {
      base: offset,
      bytes,
      split: plan.owners[0].end,
    })
    assert.equal(result.owners[i].layerCalls, result.steps * (d.end - d.start))
    offset += bytes
  }
  assert.equal(offset, q4.bytes)
})
