import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newSessionId, memoryNetwork } from '../src/distributed/index.ts'
import { validateQwen36Stage, openQwen36Stage } from '../src/runtime/index.ts'
import { planSession, deviceAssignment } from '../src/advisor/index.ts'
import manifest from '../lab/moe/parts-q4.json' with { type: 'json' }
import models from '../lab/catalog/models.json' with { type: 'json' }
import layout from '../src/runtime/qwen/layout.mjs'

const q4 = models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')
const laptops = ['A', 'B'].map((id, i) => ({
  id,
  ramBytes: i ? 2e9 : 21.2e9,
  freeBytes: i ? 2e9 : 0,
  inventory: i ? [] : [{ sha256: manifest.sha256, parts: 'all' }],
  msPerLayer: 1,
  boundaryMs: 3,
}))
const {
  options: [plan],
} = planSession({ laptops, models: [q4], contextTokens: 512 })
const assignment = deviceAssignment(plan, 'B')
const options = {
  assignment,
  session: newSessionId(),
  peer: 'A',
  parts: new Map(),
  cacheBytes: 1,
  transport: memoryNetwork()('B'),
}

test('Qwen3.6 packaged tensor spans completely cover all pinned parts after header', () => {
  const entries = Object.entries(layout).sort(
    (a, b) => a[1].offset - b[1].offset,
  )
  assert.equal(entries.length, 733)
  let offset = q4.headerBytes
  for (const [name, v] of entries) {
    assert.equal(v.offset, offset)
    const part = name.startsWith('blk.') ? Number(name.split('.')[1]) + 1 : 0
    const span = manifest.parts[part]
    assert.ok(
      offset >= span.offset && offset + v.bytes <= span.offset + span.length,
    )
    offset += v.bytes
  }
  assert.equal(offset, q4.bytes)
})

test('incomplete, stale and incorrect Qwen assignments fail before fetching WASM', async () => {
  assert.deepEqual(assignment.owner.parts, [39, 40])
  assert.throws(() => validateQwen36Stage(options), /missing/)
  for (const changes of [
    { sha256: 'f'.repeat(64) },
    { contextTokens: 131073 },
    { owner: { ...assignment.owner, start: 12, end: 14 } },
    { owner: { ...assignment.owner, parts: [39] } },
  ]) {
    await assert.rejects(
      openQwen36Stage({
        ...options,
        assignment: { ...assignment, ...changes },
      }),
      /assignment|missing|Incomplete/,
    )
  }
  assert.throws(() => validateQwen36Stage({ ...options, session: 'old' }))
  assert.throws(() => validateQwen36Stage({ ...options, peer: 'B' }))
  assert.throws(() => validateQwen36Stage({ ...options, cacheBytes: 2 ** 32 }))
  await assert.rejects(
    openQwen36Stage({ ...options, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  )
})

// Protocol only. The worker and weight handles below do no model computation.
function mockWorkers(t) {
  const previous = globalThis.Worker
  t.after(() => {
    if (previous === undefined) delete globalThis.Worker
    else globalThis.Worker = previous
  })
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(new Uint8Array(8)),
  )
  globalThis.Worker = class {
    postMessage(command) {
      const respond = (result) =>
        queueMicrotask(() => this.onmessage({ data: { result } }))
      if (command.op === 'generate')
        this.onmessage({ data: { payload: new Uint8Array(8208) } })
      else if (command.op === 'serve') respond(new Uint8Array(8192))
      else if (command.reply) respond({ tokens: [42, 248046] })
      else respond({})
    }
    terminate() {}
  }
  const parts = new Map(
    manifest.parts.map(({ part, length }) => {
      const f = new Blob()
      Object.defineProperty(f, 'size', { value: length })
      return [part, f]
    }),
  )
  const connect = memoryNetwork(),
    a = connect('A'),
    b = connect('B')
  return {
    helper: { ...options, transport: b, parts },
    coordinator: {
      ...options,
      transport: a,
      parts,
      peer: 'B',
      assignment: deviceAssignment(plan, 'A'),
    },
  }
}
test('session frames support successive sequences, strip end marker and release listeners', async (t) => {
  const { helper, coordinator } = mockWorkers(t)
  const b = await openQwen36Stage(helper)
  const a = await openQwen36Stage(coordinator)
  const ask = { prompt: [1], maxTokens: 2 }
  await assert.rejects(b.generate(ask))
  await assert.rejects(a.generate({ ...ask, prompt: [248320] }))
  await assert.rejects(a.generate({ ...ask, maxTokens: 512 }))
  const result = await a.generate(ask)
  assert.equal(result.finishReason, 'stop')
  assert.deepEqual(result.tokens, [42])
  assert.equal((await b.stats()).requests, 1)
  assert.deepEqual((await a.generate(ask)).tokens, [42])
  assert.equal((await b.stats()).requests, 2)
  a.close()
  b.close()
  const fresh = await openQwen36Stage(helper)
  coordinator.transport.close()
  await assert.rejects(fresh.stats(), /left/)
})

test('old session and corrupted answer cannot advance coordinator', async (t) => {
  const { helper, coordinator } = mockWorkers(t)
  const b = await openQwen36Stage(helper)
  const a = await openQwen36Stage({ ...coordinator, session: newSessionId() })
  const ask = { prompt: [1], maxTokens: 2 }
  await assert.rejects(a.generate(ask), /stale/)
  assert.equal((await b.stats()).requests, 0)
  const request = coordinator.transport.request
  coordinator.transport.request = async (...args) => {
    const data = await request(...args)
    data[4] ^= 1
    return data
  }
  const c = await openQwen36Stage(coordinator)
  await assert.rejects(c.generate(ask), /stale/)
  await assert.rejects(c.stats())
  b.close()
})

test('AbortSignal fences a stage and prevents late network replies', async (t) => {
  const { coordinator } = mockWorkers(t)
  const control = new AbortController()
  const waiting = Promise.withResolvers()
  coordinator.transport.request = () => waiting.promise
  const a = await openQwen36Stage({ ...coordinator, signal: control.signal })
  const answer = a.generate({ prompt: [1], maxTokens: 2 })
  control.abort()
  await assert.rejects(answer, { name: 'AbortError' })
  waiting.resolve(new Uint8Array(8224))
  await assert.rejects(a.stats())
})

test('three owners require exact coverage and reject stale previous sequences', async (t) => {
  const { coordinator, helper } = mockWorkers(t)
  const network = memoryNetwork()
  const a = network('A'),
    b = network('B'),
    c = network('C')
  const targets = [
    { peer: 'B', start: 38, end: 39 },
    { peer: 'C', start: 39, end: 40 },
  ]
  const root = { ...coordinator, transport: a, peer: undefined, targets }
  for (const changed of [
    targets.slice(1),
    [targets[0]],
    [targets[0], { ...targets[1], peer: 'B' }],
    [targets[0], { ...targets[1], start: 38 }],
  ]) {
    assert.throws(() => validateQwen36Stage({ ...root, targets: changed }))
  }
  const followers = await Promise.all(
    targets.map(({ peer: id, start, end }, i) =>
      openQwen36Stage({
        ...helper,
        transport: [b, c][i],
        assignment: {
          ...helper.assignment,
          id,
          owner: { ...assignment.owner, id, start, end, parts: [end] },
        },
      }),
    ),
  )
  const original = a.request,
    hops = []
  let old
  a.request = (id, frame, signal) => {
    old ??= frame.slice()
    hops.push(id)
    return original(id, frame, signal)
  }
  const stage = await openQwen36Stage(root)
  const query = { prompt: [1], maxTokens: 2 }
  await Promise.all([stage.stats(), stage.generate(query)])
  await stage.generate(query)
  assert.deepEqual(hops, ['B', 'C', 'B', 'C'])
  await assert.rejects(
    original('B', old, new AbortController().signal),
    /stale/,
  )
  assert.equal((await stage.stats()).requests, 4)
  c.close()
  await assert.rejects(stage.stats(), /left/)
  for (const f of followers) f.close()
})

test('adaptive routing bounds extra leases and authenticates order within a position', async (t) => {
  const { helper, coordinator } = mockWorkers(t)
  const o = { ...helper, maxExpertBanks: 2 }
  const missing = new Map(o.parts)
  missing.delete(37)
  assert.throws(() => validateQwen36Stage({ ...o, parts: missing }), /missing/)
  assert.throws(
    () => validateQwen36Stage({ ...o, maxExpertBanks: 39 }),
    /grant/,
  )
  assert.throws(
    () => validateQwen36Stage({ ...coordinator, maxExpertBanks: 2 }),
    /grant/,
  )
  assert.throws(
    () => validateQwen36Stage({ ...o, chooseExpertBanks: () => 0 }),
    /grant/,
  )
  const b = await openQwen36Stage(o)
  function frame(count, ordinal, layer, seq = 0) {
    const words = Uint32Array.of(
      0x51333603,
      ...o.session.split('-').map(Number),
      38,
      40,
      512,
      seq,
      0,
      count,
      ordinal,
    )
    const data = new Uint8Array(48 + 8208)
    data.set(new Uint8Array(words.buffer))
    data[48] = layer
    if (ordinal < count) data.set([8, 1, 2, 3, 4, 5, 6, 7, 8], 52)
    return data
  }
  const send = (data) =>
    coordinator.transport.request('B', data, new AbortController().signal)
  await assert.rejects(send(frame(3, 0, 35)), /grant/)
  await assert.rejects(send(frame(2, 1, 37)), /stale/)
  await assert.rejects(send(frame(2, 0, 37)), /selection/)
  const duplicate = frame(2, 0, 36)
  duplicate[54] = 1
  await assert.rejects(send(duplicate), /selection/)
  await send(frame(2, 0, 36))
  await assert.rejects(send(frame(2, 0, 36)), /stale/)
  await assert.rejects(send(frame(1, 1, 0)), /grant/)
  await send(frame(2, 1, 37))
  await send(frame(2, 2, 0))
  await send(frame(1, 0, 37, 1))
  await send(frame(1, 1, 0, 1))
  assert.equal((await b.stats()).routedRequests, 3)
  assert.equal((await b.stats()).requests, 5)
  b.close()
})

test('different pinned quantizations cannot share a session or advance a helper', async (t) => {
  const { helper, coordinator } = mockWorkers(t)
  const m = models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-Q5_K_M')
  const changed = {
    ...helper,
    assignment: {
      ...helper.assignment,
      modelId: m.id,
      sha256: m.files[0].sha256,
    },
    parts: new Map(
      [m.sharedBytes, ...m.blockBytes].map((size, i) => [
        i,
        Object.defineProperty(new Blob(), 'size', { value: size }),
      ]),
    ),
  }
  const b = await openQwen36Stage(changed)
  const a = await openQwen36Stage(coordinator)
  await assert.rejects(a.generate({ prompt: [1], maxTokens: 2 }), /stale/)
  assert.equal((await b.stats()).requests, 0)
  b.close()
})
