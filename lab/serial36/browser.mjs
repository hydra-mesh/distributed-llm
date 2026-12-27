import { chromium } from 'playwright'
import { build, preview } from 'vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import profiles from '../catalog/models.json' with { type: 'json' }
const { QUANT: quant, MODEL: file, REFERENCE } = process.env
const refs = readFileSync(REFERENCE, 'utf8').trim().split('\n').map(JSON.parse)
const profile = profiles.find((p) => p.id === 'Qwen3.6-35B-A3B-' + quant)
const manifest = JSON.parse(
  execFileSync('python3', [
    'lab/moe/parts.py',
    '--hash',
    '--quant',
    quant,
    file,
  ]),
)
assert.equal(manifest.sha256, profile.files[0].sha256)
assert.equal(manifest.parts.length, 41)
assert.deepEqual(
  refs.map((r) => r.id),
  ['mini', 'correction'],
)
assert.ok(refs.every((r) => r.sha256 === manifest.sha256))
const config = {
  root: resolve('lab/serial36'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  build: { target: 'es2023', assetsInlineLimit: 0 },
}
await build(config)
const server = await preview({
  ...config,
  preview: { host: '127.0.0.1', port: 5438, strictPort: true },
})
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  await page.goto(server.resolvedUrls.local[0])
  await page.setInputFiles('input', file)
  const { rows, stats } = await page.evaluate(
    (opts) => window.testVariant(opts),
    { quant, refs, manifest },
  )
  const kernel = createHash('sha256')
    .update(readFileSync('lib/runtime/qwen36.wasm'))
    .digest('hex')
  console.log(
    JSON.stringify({
      quant,
      manifest,
      browser: browser.version(),
      kernel,
      rows,
      stats,
    }),
  )
  const positions = rows.reduce(
    (n, r, i) =>
      n +
      refs[i].input.length +
      r.tokens.length -
      (r.finishReason === 'length' ? 1 : 0),
    0,
  )
  for (const s of stats) {
    assert.equal(s.layerCalls, 20 * positions)
    assert.equal(s.expertCalls, 8 * s.layerCalls)
    assert.equal(s.requests, positions)
    assert.ok(s.peakCacheBytes <= 384 * 2 ** 20)
  }
  assert.equal(
    stats.reduce((n, s) => n + s.shard.bytes, 0),
    profile.bytes,
  )
  assert.ok(
    rows.every((r) => r.matched),
    'Mismatch with native greedy tokens',
  )
} finally {
  await browser.close()
  await server.close()
}
