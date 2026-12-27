// Pure, offline simulation. No weights, storage writes or browser needed.
import assert from 'node:assert/strict'
import {
  planQwen36Session,
  projectedStorage,
} from '@hydra-mesh/distributed-llm/advisor'
import manifest from '@hydra-mesh/distributed-llm/parts-q4.json' with { type: 'json' }

const laptops = ['A', 'B', 'C'].map((id, i) => ({
  id,
  ramBytes: [7.8e9, 500e6, 750e6][i],
  freeBytes: i ? 700e6 : 0,
  inventory: i ? [] : [{ sha256: manifest.sha256, parts: 'all' }],
  cacheBytes: 384 * 2 ** 20,
  msPerLayer: i + 1,
  boundaryMs: 3,
}))

function simulate(contextTokens, laptops) {
  const {
    options: [plan],
    rejected,
  } = planQwen36Session({ contextTokens, laptops })
  console.log(
    JSON.stringify({
      contextTokens,
      cacheMiB: laptops.map((d) => d.cacheBytes / 2 ** 20),
      rejected,
      owners: plan?.owners.map(({ id, start, end, ramBytes }) => ({
        id,
        start,
        end,
        ramBytes,
      })),
      peerBytes: plan?.peerBytes,
    }),
  )
  return { plan, rejected }
}

const initial = simulate(512, laptops)
assert.deepEqual(
  initial.plan.owners.map((o) => o.id),
  ['A'],
)
assert.equal(initial.plan.peerBytes, 0)
const full = simulate(131072, laptops)
assert.equal(full.plan, undefined)
assert.equal(full.rejected[0].reason, 'capacity')

// Only C must make room for the last full attention layer's KV state.
const reduced = laptops.map((d) =>
  d.id === 'C' ? { ...d, cacheBytes: 128 * 2 ** 20 } : d,
)
const { plan } = simulate(131072, reduced)
assert.deepEqual(
  plan.owners.map((o) => o.end),
  [38, 39, 40],
)
assert.equal(plan.internetBytes, 0)
assert.deepEqual(
  plan.required.map((t) => [t.from, t.to, t.part]),
  [
    ['A', 'B', 39],
    ['A', 'C', 40],
  ],
)

// In production re-read verified inventories after the actual transfers.
const ready = simulate(131072, projectedStorage(reduced, plan))
assert.deepEqual(ready.plan.owners, plan.owners)
assert.equal(ready.plan.peerBytes, 0)
