import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { footprint } from '../src/profile.ts'
import { PlacementError, plan } from '../src/placement.ts'
import { expectSize } from '../node_modules/@hydra-mesh/peer-network/dist/protocol.js'
const json = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url)))
const files = json('../lab/layers.json')
test('f16 KV and recurrent state agree with logged allocations', () => {
  assert.equal(
    footprint(files.q4, 2048).state.reduce((a, b) => a + b),
    24 * 2 ** 20,
  )
  assert.equal(
    footprint(files['4b'], 131072).state.reduce((a, b) => a + b),
    (4096 + 50.25) * 2 ** 20,
  )
  for (const bad of [0, -1, '2048', NaN, Infinity, 1.1, null, 32769])
    assert.throws(() => footprint(files.q4, bad), PlacementError)
  for (const bad of [null, false, Symbol(), 1n, '4', NaN])
    assert.throws(
      () =>
        plan(
          [{ id: 'ok', reserve: 0, budget: 64, msPerLayer: 1, boundaryMs: 0 }],
          [bad],
        ),
      PlacementError,
    )
})
test('actual pinned peer-network body size boundary', () => {
  for (const size of [131071, 131072])
    assert.equal(expectSize(new Uint8Array(size)), size)
  assert.throws(() => expectSize(new Uint8Array(131073)), { code: 'invalid' })
})
test('UI digest manifest agrees with lab fixtures', () => {
  const lab = Object.values(json('../lab/models.json'))
  for (const { bytes, sha, url } of json('../src/models.json')) {
    assert(
      lab.some(
        (m) => m.bytes === bytes && m.sha256 === sha && m.source === url,
      ),
    )
  }
})

import { failureCode } from '../src/diagnostics.ts'
test('export codes never include error text from an engine',()=>{
  assert.equal(failureCode('Error: bad_alloc session excerpt'),'allocation')
  assert.equal(failureCode('TypeError: Failed to fetch https://not-shared'),'network')
  assert.equal(failureCode('GGUF SHA-256 mismatch'),'integrity')
  assert.equal(failureCode('unrecognized document path'),'runtime')
})
