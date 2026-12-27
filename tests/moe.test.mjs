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
