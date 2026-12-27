import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unpack, response } from '../lab/moe/frames.mjs'
import { route } from '../lab/moe/decoder.mjs'
import { tensors } from '../lab/moe/tensors.mjs'
import { readFile } from 'node:fs/promises'
import models from '../lab/catalog/models.json' with { type: 'json' }
import weights from '../lab/moe/weights.json' with { type: 'json' }

test('Qwen3.6 layout and selected-byte projection agree with the lab pin', () => {
  const m = models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')
  assert.deepEqual(m.files, [weights])
  assert.equal(m.routedExpertBytes.reduce((a, b) => a + b) / 32, 611516416)
})

test('in-place stage reply excludes request framing, including nested views', () => {
  const bytes = new Uint8Array(10000).subarray(3, 8211)
  bytes[0] = 1
  const { x, i } = unpack('layers', bytes)
  assert.equal(i, 1)
  x[0] = 3.5
  const reply = response(x)
  assert.equal(reply.length, 8192)
  assert.equal(new Float32Array(reply.buffer)[0], 3.5)
  assert.throws(() => unpack('layers', bytes.subarray(1)))
  bytes[4] = 1
  assert.throws(() => unpack('layers', bytes))
  bytes[5] = 7
  assert.deepEqual(unpack('experts', bytes).ids, [7])
  bytes[4] = 2
  bytes[6] = 7
  assert.throws(() => unpack('experts', bytes))
  bytes[6] = 6
  assert.throws(() => unpack('experts', bytes))
  bytes[6] = 255
  new DataView(bytes.buffer, 3).setFloat32(16, NaN, true)
  assert.throws(() => unpack('experts', bytes))
})

test('top eight renormalization is stable with large logits and ties', () => {
  const { ids, weights } = route(
    Float32Array.from({ length: 256 }, (_, i) => 1e4 + Math.floor(i / 2)),
  )
  assert.deepEqual(ids, [254, 255, 252, 253, 250, 251, 248, 249])
  assert.ok(Math.abs(weights.reduce((a, b) => a + b) - 1) < 1e-6)
  assert.equal(weights[0], weights[1])
})

test('routed matrices read one expert and evict least recently used weights', async () => {
  const { instance } = await WebAssembly.instantiate(
    await readFile('src/distributed/kernel.wasm'),
  )
  const seen = []
  const t = tensors(
    { gate: { dims: [256, 1, 256], bytes: 144 * 256, offset: 64, kind: 12 } },
    (offset, size) => {
      assert.equal(size, 144)
      seen.push((offset - 64) / 144)
      return new Uint8Array(size)
    },
    instance.exports,
    288,
  )
  const x = new Float32Array(256)
  for (const i of [1, 3, 1, 5, 3]) t.mat('gate', x, i)
  assert.deepEqual(seen, [1, 3, 5, 3])
  assert.equal(t.stats.peakCacheBytes, 288)
  assert.equal(t.stats.hitBytes, 144)
  assert.throws(() => t.mat('gate', x, 256))
  assert.throws(() => t.mat('gate', x))
})

import { assess } from '../lab/moe/score.mjs'
const result = (name) =>
  new URL('../lab/moe/results/' + name + '.jsonl', import.meta.url)
async function rows(name) {
  return (await readFile(result(name), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

test('published model comparison uses the same fixed input and gives exact token IDs', async () => {
  const reference = await rows('reference')
  const allocated = await rows('allocation')
  for (const [index, row] of allocated.entries()) {
    assert.equal(row.contextSize, 131072)
    assert.equal(row.sha256, weights.sha256)
    assert.deepEqual(row.input, reference[index].input)
    assert.deepEqual(row.output, reference[index].output)
  }
  const measurements = await rows('count')
  assert.deepEqual(
    measurements.map((m) => m.mode),
    ['local', 'layers', 'experts'],
  )
  for (const m of measurements) {
    assert.equal(m.sha256, weights.sha256)
    assert.deepEqual(m.tokens, reference[0].output)
    const sum = (k) => m.owners.reduce((a, b) => a + b[k], 0)
    assert.equal(sum('expertCalls'), 320 * m.steps)
    assert.equal(sum('sharedCalls'), 40 * m.steps)
    assert.equal(sum('expertBytes') + sum('hitBytes'), 611516416 * m.steps)
    assert.ok(sum('peakCacheBytes') <= m.cache)
    assert.equal(
      m.bytes,
      m.requests * 8208 +
        8192 * (m.mode === 'experts' ? m.remoteCount : m.requests),
    )
  }
})
test('fixed note reviews match the current synthetic outputs', () => {
  const split = assess(result('dutch'))
  const direct = assess(result('direct'))
  assert.equal(split.notes.afterGate, 3)
  assert.equal(direct.notes.afterGate, 10)
  assert.equal(direct.notes.delivered, 3)
  assert.equal(direct.gate.skipped, 5)
})

test('zero cache still executes all experts and Dutch correction is consistent', async () => {
  const [uncached] = await rows('no-cache')
  const [cached] = await rows('count')
  assert.deepEqual(uncached.tokens, cached.tokens)
  assert.equal(uncached.owners[0].hitBytes, 0)
  assert.equal(
    uncached.owners[0].expertBytes,
    cached.owners[0].expertBytes + cached.owners[0].hitBytes,
  )
  const [, expected] = await rows('reference')
  assert.equal(expected.synthetic, 'Daan')
  const actual = await rows('correction')
  assert.deepEqual(
    actual.map((a) => a.mode),
    ['local', 'layers', 'experts'],
  )
  for (const a of actual) {
    assert.deepEqual(a.tokens, expected.output)
    assert.equal(a.steps, expected.input.length + a.tokens.length - 1)
    assert.equal(
      a.owners.reduce((s, b) => s + b.expertCalls, 0),
      320 * a.steps,
    )
  }
})

test('the two-browser Dutch note matches the independent full prompt reference', async () => {
  const [run] = await rows('wiki')
  const expected = (await rows('direct')).find((r) => r.id === 'wiki')
  assert.equal(run.mode, 'layers')
  assert.equal(run.sha256, expected.sha256)
  assert.equal(run.steps, expected.input.length + expected.output.length - 1)
  assert.equal(run.requests, run.steps)
  assert.equal(run.owners.length, 2)
  assert.ok(run.owners.every((o) => o.expertCalls === run.steps * 20 * 8))
  assert.deepEqual(run.tokens, expected.output)
})
