import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { tensors } from '../src/runtime/qwen/tensors.mjs'

// Real SIMD projection of tiny Q8_0 experts. First coefficient identifies
// the expert, so stale hits or mixing the offsets of two banks are visible.
const stride = 34,
  base = 256 * stride
async function fixture(bytes) {
  const { instance } = await WebAssembly.instantiate(
    await readFile('src/distributed/kernel.wasm'),
  )
  const x = new Float32Array(32)
  x[0] = 1
  const t = tensors(
    {
      a: { kind: 8, offset: 0, dims: [32, 1, 256], bytes: base },
      b: { kind: 8, offset: base, dims: [32, 3, 256], bytes: 3 * base },
    },
    (offset, size) => {
      const buf = new Uint8Array(size)
      for (let i = 0; i < size; i += stride)
        buf.set([0, 60, (offset + i) / stride], i)
      return buf
    },
    instance.exports,
    bytes,
  )
  let total = 0
  function select(id, bank = 'a') {
    const rows = bank === 'a' ? 1 : 3
    const values = t.mat(bank, x, id)
    for (let i = 0; i < rows; i++)
      assert.equal(values[i], ((id * rows + i + 128) % 256) - 128)
    total += rows * stride
    assert.equal(t.stats.hitBytes + t.stats.expertBytes, total)
    assert.ok(t.stats.cacheBytes >= 0)
    assert.ok(t.stats.cacheBytes <= t.stats.cacheLimitBytes)
  }
  return { ...t, select }
}

test('repeated scans larger than the expert cache retain earlier matrices', async () => {
  const t = await fixture(64 * stride)
  // Strict LRU gets zero hits for this access sequence.
  for (let pass = 0; pass < 100; pass++)
    for (let i = 0; i < 96; i++) t.select(i)
  assert.ok(t.stats.hitBytes > 0.5 * 9600 * stride)
  assert.ok(t.stats.bypassBytes > 0)
  assert.equal(t.stats.peakCacheBytes, 64 * stride)
})

test('reassignment drops forbidden matrices in both queues and keeps the others', async () => {
  const t = await fixture(32 * stride)
  for (const i of [0, 1, 2, 3]) t.select(i)
  t.evictOutside(
    (offset, size) => offset >= stride && offset + size <= 3 * stride,
  )
  assert.equal(t.stats.cacheBytes, 2 * stride)
  for (const i of [0, 1, 2, 3]) t.select(i)
  assert.equal(t.stats.hitBytes, 2 * stride)
  assert.equal(t.resizeCache(0), 0)
  t.select(0)
  t.select(0)
  assert.equal(t.stats.hitBytes, 2 * stride)
  for (const bytes of [-1, 0.5, NaN, Infinity, 2 ** 31 + 1])
    assert.throws(() => t.resizeCache(bytes), /budget/)
  assert.equal(t.stats.cacheLimitBytes, 0)
  t.resizeCache(stride)
  t.select(0)
  t.select(0)
  assert.equal(t.stats.hitBytes, 3 * stride)
})

test('mixed expert sizes remain within a changing byte budget', async () => {
  const t = await fixture(0)
  let seed = 193
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  for (let i = 0; i < 20000; i++) {
    if (i % 173 === 0) {
      const limit = next() % (stride * 80)
      assert.ok(t.resizeCache(limit) <= limit)
      assert.equal(t.stats.cacheLimitBytes, limit)
    }
    t.select(next() >>> 24, next() >>> 31 ? 'a' : 'b')
  }
  assert.ok(t.stats.hitBytes > 0)
  assert.ok(t.stats.peakCacheBytes <= stride * 80)
  t.evictOutside(() => false)
  assert.equal(t.stats.cacheBytes, 0)
})
