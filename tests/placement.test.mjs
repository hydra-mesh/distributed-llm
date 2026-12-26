import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plan, Cursor, PlacementError } from '../src/placement.ts'
const d = { id: 'a', budget: 12, reserve: 2, msPerLayer: 1, boundaryMs: 3 }
test('growth, unequal participants, fallback', () => {
  const slow = { ...d, id: 'b', msPerLayer: 4 }
  assert.deepEqual(
    plan([slow, d], [5, 5]).stages.map((s) => s.id),
    ['a'],
  )
  assert.equal(plan([d, slow], [5, 5, 6]).ms, 9)
  assert.throws(() => plan([d], [5, 6]), /Insufficient/)
  for (const bad of [null, undefined, NaN, '4', {}, [], Infinity, -1, 0.5]) {
    assert.throws(() => plan([{ ...d, budget: bad }], [1]), PlacementError)
    assert.throws(() => plan([d], [bad]), PlacementError)
  }
  assert.throws(() => plan([d, d], [1]), /id/)
})
let seed = Number(process.env.SEED ?? 47289)
const rand = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
test(
  'fuzz ordered partition vs exhaustive cut and lease events seed ' + seed,
  () => {
    const c = new Cursor()
    for (let i = 0; i < Number(process.env.CASES ?? 3000); i++) {
      const layers = Array.from({ length: rand(8) + 1 }, () => 1 + rand(5))
      const b = { ...d, id: '🐲', budget: rand(30), msPerLayer: 1 + rand(5) }
      const sum = (a) => a.reduce((s, n) => s + n, 0)
      const costs = []
      for (let k = 0; k <= layers.length; k++) {
        if (
          sum(layers.slice(0, k)) <= 10 &&
          (k === layers.length || sum(layers.slice(k)) + 2 <= b.budget)
        )
          costs.push(
            k +
              (layers.length - k) * b.msPerLayer +
              (k && k < layers.length ? 3 : 0),
          )
      }
      if (costs.length)
        assert.equal(plan([d, b], layers).ms, Math.min(...costs))
      else assert.throws(() => plan([d, b], layers), /Insufficient/)
      const e = c.replace(),
        n = c.snapshot.next
      if (rand(2)) {
        c.pause()
        assert.equal(c.accept(e, n), false)
        c.resume()
      }
      assert.equal(c.accept(e - 1, n), false)
      assert.equal(c.accept(e, n + 1), false)
      assert.equal(c.accept(e, n), true)
      assert.equal(c.accept(e, n), false)
    }
    c.cancel()
    assert.throws(() => c.replace(), /closed/)
  },
)
