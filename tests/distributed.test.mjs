import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  estimateStage,
  planStages,
  validateStages,
  newSessionId,
  StageError,
  memoryNetwork,
  serveStage,
  generateStages,
  shareStageWeights,
  remoteStageWeights,
} from '../src/distributed/index.ts'
import { activation, bounded, packet } from '../src/distributed/endpoint.ts'
import { groups } from '../src/distributed/manifest.ts'

const session = newSessionId()
const source = new Blob()
const cfg = {
  session,
  generation: 1,
  context: 128,
  prompt: [1],
  maxTokens: 1,
  budgetBytes: 2 ** 30,
  source,
}
test('exact manifest, aligned ranges and page allocation', async () => {
  const plan = estimateStage({ start: 0, end: 24 }, 128, true)
  let end = 5947744
  for (const s of plan.spans.toSorted((a, b) => a.offset - b.offset)) {
    assert.equal(s.offset, end)
    assert.equal(s.offset % 32, 0)
    let pos = 0
    for (const [, addr, kind, , rows, stride] of groups[s.id].tensors) {
      assert.ok([0, 6, 8, 12, 14].includes(kind))
      assert.equal(addr, pos)
      pos += rows * stride
    }
    assert.equal(s.bytes, pos)
    end += s.bytes
  }
  assert.equal(end, 491400032)
  assert.equal(plan.kvBytes, 24 * 128 * 1024)
  assert.equal(plan.wasmBytes % 65536, 0)
  const { instance } = await WebAssembly.instantiate(
    await readFile('src/distributed/kernel.wasm'),
  )
  assert.equal(instance.exports.memory.buffer.byteLength, 0)
  assert.throws(
    () => validateStages({ ...cfg, budgetBytes: plan.bytes - 1 }),
    StageError,
  )
  assert.deepEqual(validateStages({ ...cfg, budgetBytes: plan.bytes }), [plan])
})
test('constrained coordinator and metamorphic budget growth', () => {
  const device = {
    id: 'host',
    budget: 365000000,
    reserve: 1000000,
    msPerLayer: 1,
    boundaryMs: 0,
  }
  const peer = { ...device, id: 'peer', msPerLayer: 2, boundaryMs: 5 }
  const split = planStages([device, peer], 128)
  assert.equal(split.targets.length, 1)
  assert.equal(split.stages[0].id, 'host')
  assert.deepEqual(
    planStages([{ ...device, budget: 550000000 }, peer], 128).targets,
    [],
  )
  assert.throws(() =>
    planStages(
      [
        { ...device, budget: 1 },
        { ...peer, budget: 1e9 },
      ],
      128,
    ),
  )
  const plans = validateStages({
    ...cfg,
    targets: split.targets,
    transport: memoryNetwork()('host'),
  })
  assert.deepEqual(
    plans.map((p) => p.bytes + device.reserve),
    split.stages.map((s) => s.bytes),
  )
})
test('invalid input, EOS and cancellation before allocation', async () => {
  for (const bad of [
    { context: 1 },
    { context: NaN },
    { prompt: [-1] },
    { replay: [151645, 2], maxTokens: 2 },
    { generation: 0 },
    { generation: 2 ** 32 },
    { signal: {} },
    { transport: {} },
    { prompt: new Array(2) },
    { prompt: [151936] },
    { targets: [null] },
  ])
    await assert.rejects(generateStages({ ...cfg, ...bad }), StageError)
  await assert.rejects(
    generateStages({ ...cfg, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  )
})
const seed = Number(process.env.SEED ?? 51730)
test('activation corruption and stale lease fuzz seed ' + seed, async () => {
  let state = seed
  const rand = (n) =>
    (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n
  const net = memoryNetwork(),
    a = net('a'),
    b = net('b')
  const owner = { ...cfg, start: 12, end: 24, transport: b, coordinator: 'a' }
  const dispose = serveStage(owner)
  const signal = new AbortController().signal
  for (let i = 0; i < Number(process.env.CASES ?? 1000); i++) {
    const data = packet(session, 1, owner, 0, new Float32Array(896))
    new DataView(data.buffer).setFloat32(
      36 + 4 * rand(896),
      [NaN, Infinity, -Infinity, 1e7][rand(4)],
      true,
    )
    assert.throws(() => activation(data), StageError)
    await assert.rejects(a.request('b', data, signal), StageError)
  }
  dispose()
  dispose()
  a.close()
  b.close()
})
test('fragment boundary and retry after interrupted range', async () => {
  const range = { start: 5, end: 6 }
  const { offset } = estimateStage(range, 1).spans[0]
  let handler,
    fail = true
  const lengths = []
  const room = {
    handleRequest(topic, h) {
      handler = h
      return () => {}
    },
    async request(topic, data) {
      return handler({
        peerId: 'helper',
        data,
        signal: new AbortController().signal,
      })
    },
  }
  shareStageWeights(room, 'helper', range, {
    async read(at, n) {
      lengths.push(n)
      if (fail && at !== offset) throw Error('dropped')
      return Uint8Array.from({ length: n }, (_, i) => (at + i) % 251)
    },
  })
  const reader = remoteStageWeights(room, 'host')
  await assert.rejects(reader.read(offset - 1, 1), StageError)
  await assert.rejects(reader.read(offset, 131073), /dropped/)
  fail = false
  for (const n of [131071, 131072, 131073, 2 ** 20]) {
    const bytes = await reader.read(offset, n)
    assert.ok(bytes.every((v, i) => v === (offset + i) % 251))
  }
  assert.ok(Math.max(...lengths) === 131072)
})
test('uncooperative request and late completion cannot delay cancellation', async () => {
  const controller = new AbortController()
  const { promise, resolve } = Promise.withResolvers()
  const work = bounded(promise, controller.signal)
  controller.abort()
  await assert.rejects(work, { name: 'AbortError' })
  resolve(42)
  assert.equal(
    await bounded(Promise.resolve(43), new AbortController().signal),
    43,
  )
})
