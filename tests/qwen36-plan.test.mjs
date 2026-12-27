import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  planQwen36Session,
  qwen36Memory,
  deviceAssignment,
} from '../src/advisor/index.ts'
import { validateQwen36Stage } from '../src/runtime/index.ts'
import manifest from '../lab/moe/parts-q4.json' with { type: 'json' }

const cacheBytes = 384 * 2 ** 20
const local = {
  id: 'A',
  ramBytes: 4e9,
  cacheBytes,
  freeBytes: 0,
  inventory: [{ sha256: manifest.sha256, parts: 'all' }],
  msPerLayer: 1,
  boundaryMs: 3,
}
test('FP32 session budgets reserve the full context and bound the expert cache independently', () => {
  const memory = qwen36Memory(131072, 0, 40, cacheBytes)
  assert.equal(memory.kvBytes, 5 * 2 ** 30)
  assert.equal(memory.ramBytes, 8404278240)
  assert.equal(qwen36Memory(131072, 0, 3, 0).kvBytes, 0)
  const choose = (ramBytes, contextTokens = 131072) =>
    planQwen36Session({ laptops: [{ ...local, ramBytes }], contextTokens })
  assert.equal(choose(4e9, 512).options.length, 1)
  assert.equal(choose(memory.ramBytes - 1).rejected[0].reason, 'capacity')
  assert.throws(() => choose(9e9, 131073))
  const plan = choose(memory.ramBytes).options[0]
  assert.equal(plan.owners[0].ramBytes, memory.ramBytes)
  assert.equal(plan.owners[0].cacheBytes, cacheBytes)
  assert.equal(plan.peerBytes, 0)
  const parts = new Map(
    manifest.parts.map(({ part, length }) => [
      part,
      Object.defineProperty(new Blob(), 'size', { value: length }),
    ]),
  )
  const options = {
    assignment: deviceAssignment(plan, 'A'),
    session: '1-2-3-4',
    parts,
    cacheBytes,
  }
  assert.equal(validateQwen36Stage(options).targets.length, 0)
  assert.throws(
    () => validateQwen36Stage({ ...options, cacheBytes: cacheBytes + 1 }),
    /RAM/,
  )
})
test('laptop-specific cache grants change placement without changing inventory', () => {
  const b = {
    ...local,
    id: 'B',
    cacheBytes: 0,
    ramBytes: 6e9,
    inventory: [],
    freeBytes: 22e9,
  }
  const {
    options: [plan],
  } = planQwen36Session({ laptops: [local, b], contextTokens: 131072 })
  assert.deepEqual(
    plan.owners.map((o) => o.cacheBytes),
    [cacheBytes, 0],
  )
  assert.equal(plan.owners[0].end, plan.owners[1].start)
  assert.ok(plan.peerBytes > 0)
  assert.equal(plan.internetBytes, 0)
})
