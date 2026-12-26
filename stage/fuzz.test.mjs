import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frame, readFrame } from './frame.ts'
import { Endpoint, checkBudget, generate } from './pipeline.ts'

let seed = Number(process.env.SEED ?? 472)
const sample = () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
const lease = 'a'.repeat(32)
const signal = new AbortController().signal
const vector = new Float32Array(64).fill(1)
test(
  'seed ' + seed + ' activation framing and invalid endpoint state',
  async () => {
    const endpoint = new Endpoint('/unused.js')
    for (const pos of [-1, 0.5, NaN, 512])
      assert.throws(() => frame(lease, pos, vector))
    assert.throws(() => frame('invalid', 1, vector))
    assert.throws(() => frame(lease, 1, vector.slice(1)))
    for (let i = 0; i < Number(process.env.CASES ?? 500); i++) {
      const pos = Math.floor(sample() * 512)
      const b = frame(lease, pos, vector)
      assert.deepEqual(readFrame(b, lease, pos), vector)
      assert.throws(() => readFrame(b, lease, pos + 1))
      assert.throws(() =>
        readFrame(b.slice(0, Math.floor(sample() * 276)), lease, pos),
      )
      b[Math.floor(sample() * 16)] ^= 1
      assert.throws(() => readFrame(b, lease, pos))
      await assert.rejects(endpoint.rpc(b, signal))
      const invalid = frame(lease, pos, vector)
      new Float32Array(invalid.buffer, 20)[Math.floor(sample() * 64)] = NaN
      assert.throws(() => readFrame(invalid, lease, pos))
    }
    for (const input of [
      { lease, begin: -1, end: 3 },
      { lease, begin: 0, end: 6 },
      {},
      null,
      '🧠',
      false,
    ]) {
      await assert.rejects(endpoint.rpc(input, signal))
    }
    endpoint.stop()
  },
)
test('budget and invalid inputs fail before fetch', async () => {
  assert.equal(checkBudget(800 * 1024, 2, true), 756992)
  for (const args of [
    [-1, true],
    [6, true],
    [1, null],
  ])
    assert.throws(() => checkBudget(2048 * 1024, ...args))
  assert.throws(() => checkBudget(800 * 1024, 5, true))
  for (const bad of [NaN, Infinity, -1, null, {}, '512', 5.5]) {
    assert.throws(() => checkBudget(bad, 5, true))
    await assert.rejects(generate({ count: bad, signal }), RangeError)
  }
  for (const options of [
    { count: 513 },
    { workers: 0 },
    { workers: 6 },
    { targets: ['a'] },
    { targets: null },
    { targets: [false] },
    { budgetBytes: 100 },
  ]) {
    await assert.rejects(generate({ count: 1, signal, ...options }), RangeError)
  }
  await assert.rejects(generate({ count: 1, signal: AbortSignal.abort() }))
})
