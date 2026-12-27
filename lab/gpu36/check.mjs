// Replay the recorded software measurements without a browser or model.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import manifest from '../moe/parts-q4.json' with { type: 'json' }
import layout from '../../src/runtime/qwen/layout.mjs'

const read = (file) => readFile(new URL(file, import.meta.url), 'utf8')
const rows = (await read('results.jsonl')).trim().split('\n').map(JSON.parse)
const shader = createHash('sha256')
  .update((await read('expert.wgsl')).replaceAll('\r\n', '\n'))
  .digest('hex')
assert.deepEqual(
  rows.map((r) => r.layer),
  [0, 39],
)
for (const row of rows) {
  assert.equal(row.status, 'PASS')
  assert.equal(row.isFallbackAdapter, true)
  assert.equal(row.architecture, 'swiftshader')
  assert.equal(row.shaderSha256, shader)
  assert.equal(row.partSha256, manifest.sha256ByPart[row.layer + 1])
  assert.equal(row.experts.length, 8)
  assert.equal(new Set(row.experts).size, 8)
  assert.ok(row.experts.every((i) => Number.isInteger(i) && i >= 0 && i < 256))
  const tensors = ['gate', 'up', 'down'].map(
    (n) => layout['blk.' + row.layer + '.ffn_' + n + '_exps'],
  )
  assert.deepEqual(
    tensors.map((t) => t.kind),
    [12, 12, row.down],
  )
  assert.equal(
    row.weightBytes,
    tensors.reduce((n, t) => n + (t.bytes * 8) / 256, 0),
  )
  assert.equal(row.outputSize, 8 * 2048)
  assert.equal(row.residentMs.length, 3)
  for (const ms of [row.firstMs, ...row.residentMs])
    assert.ok(Number.isFinite(ms) && ms > 0)
  for (const [delta, limit] of [
    [row.maxAbs, 1e-4],
    [row.relativeL2, 1e-5],
  ])
    assert.ok(Number.isFinite(delta) && delta >= 0 && delta < limit)
}
