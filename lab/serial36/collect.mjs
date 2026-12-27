// Assemble only local output from trusted, pinned qualification jobs.
// Usage: node lab/serial36/collect.mjs native-directory browser-directory empty-output-directory
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import models from '../catalog/models.json' with { type: 'json' }
import q4 from '../moe/parts-q4.json' with { type: 'json' }
const [native, dual, out] = process.argv.slice(2)
assert.ok(native && dual && out)
const files = models
  .filter((m) => m.id.startsWith('Qwen3.6-35B-A3B-'))
  .sort((a, b) => a.bytes - b.bytes)
const rows = [],
  parts = {}
const digest = createHash('sha256')
  .update(await readFile('src/runtime/qwen36.wasm'))
  .digest('hex')
const input = async (dir, q) =>
  (await readFile(join(dir, q + '.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
for (const m of files) {
  const q = m.quant
  const first = await input(native, q),
    second = await input(dual, q)
  assert.equal(first.length, 2)
  assert.equal(second.length, 3)
  const { manifest, ...browser } = second.pop()
  assert.equal(manifest.sha256, m.files[0].sha256)
  assert.equal(browser.quant, q)
  assert.equal(browser.kernel, digest)
  if (q === 'UD-Q4_K_M') assert.deepEqual(manifest, q4)
  assert.equal(manifest.sha256ByPart.length, 41)
  assert.equal(manifest.parts.length, 41)
  let offset = 0
  for (const [part, length] of [m.sharedBytes, ...m.blockBytes].entries()) {
    assert.deepEqual(manifest.parts[part], { part, offset, length })
    assert.match(manifest.sha256ByPart[part], /^[a-f0-9]{64}$/)
    offset += length
  }
  assert.equal(offset, m.bytes)
  for (const [i, id] of ['mini', 'correction'].entries()) {
    const r = first[i],
      s = second[i],
      b = browser.rows[i]
    assert.equal(r.quant, q)
    assert.equal(r.id, id)
    assert.equal(r.sha256, manifest.sha256)
    for (const k of [
      'id',
      'quant',
      'sha256',
      'input',
      'output',
      'synthetic',
      'modelBytes',
    ])
      assert.deepEqual(s[k], r[k])
    assert.equal(b.id, id)
    assert.deepEqual(b.tokens, s.output)
    assert.equal(b.synthetic, s.synthetic)
    assert.equal(b.matched, true)
  }
  parts[q] = manifest
  rows.push({ quant: q, first, second, browser })
}
await mkdir(out, { recursive: true })
await writeFile(
  join(out, 'parts.json'),
  JSON.stringify(parts, null, 2) + '\n',
  { flag: 'wx' },
)
await writeFile(
  join(out, 'results.jsonl'),
  rows.map((r) => JSON.stringify(r) + '\n').join(''),
  { flag: 'wx' },
)
