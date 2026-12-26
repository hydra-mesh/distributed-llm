import { readFileSync } from 'node:fs'
import { plan, Cursor } from '../src/placement.ts'
import { footprint } from '../src/profile.ts'
import assert from 'node:assert/strict'
const files = JSON.parse(
  readFileSync(new URL('../lab/layers.json', import.meta.url)),
)
const MiB = 2 ** 20
const cursor = new Cursor()
let epoch = 0
// Unified budgets after other workloads. Reserve head on every eligible owner conservatively.
const fast = { id: 'fast', budget: 4500, msPerLayer: 6, boundaryMs: 3 }
const slow = { id: 'slow', budget: 3400, msPerLayer: 14, boundaryMs: 8 }
const newcomer = { id: 'new', budget: 4096, msPerLayer: 9, boundaryMs: 6 }
const rows = []
function event(name, tokens, participants, expected) {
  const { shared, layers } = footprint(files['4b'], tokens)
  const devices = participants.map((d) => ({
    ...d,
    budget: d.budget * MiB,
    reserve: shared + 800 * MiB,
  }))
  const old = epoch
  // Revoke prior generation before trying to admit the next one.
  if (cursor.snapshot.state === 'running') cursor.pause()
  let placement
  try {
    placement = plan(devices, layers)
  } catch (e) {
    if (!/Insufficient/.test(e.message)) throw e
  }
  const offset = cursor.snapshot.next
  assert.equal(cursor.accept(old, offset), false)
  assert.equal(placement?.stages.length ?? 0, expected, name)
  if (placement) {
    epoch = cursor.replace()
    assert(!cursor.accept(old, offset))
    assert(cursor.accept(epoch, offset))
  }
  rows.push({
    name,
    tokens,
    devices,
    placement: placement ?? null,
    cursor: cursor.snapshot,
  })
}
event('start', 2048, [fast, slow], 1)
event('growth', 65536, [fast, slow], 2)
event('new peer', 65536, [fast, newcomer, slow], 2)
event('memory pressure', 131072, [fast, newcomer, slow], 3)
event('owner asleep', 131072, [fast, slow], 0)
event('return and re-admit', 131072, [fast, newcomer, slow], 3)
event(
  'budget reduction',
  131072,
  [{ ...fast, budget: 1100 }, newcomer, slow],
  0,
)
event('smaller window after reset', 2048, [newcomer, slow], 1)
console.log(
  JSON.stringify(
    {
      kind: 'SIMULATION',
      status: 'PASS',
      notes:
        'Illustrative speeds and memory budgets. Cursor counts accepted test events, not generated model tokens.',
      rows,
    },
    null,
    2,
  ),
)
