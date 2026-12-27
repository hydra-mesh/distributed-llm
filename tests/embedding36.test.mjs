import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { tensors } from '../src/runtime/qwen/tensors.mjs'

// SHA-256 of little-endian FP32 vectors returned by libggml-base.so from
// @node-llama-cpp/linux-x64@3.22.5 dequantize_row_q8_0, _q5_K and _q6_K.
// Deterministic packed values cross block boundaries, including subnormal d.
const rows = [
  [
    8,
    34,
    32,
    '25862adedfd6365eb81be2cb54f0cafcbf6fd109c9ae571510931b641d9d62f6',
  ],
  [
    13,
    176,
    256,
    '51b3ffaaf84b83b0ff193c8a681e4f1eebb83696e7b5b2fc0d1fad00d9e8e32d',
  ],
  [
    14,
    210,
    256,
    '60271c2b8c5be014459c5bf741a740c0853ec9cd14254e6c5d677e76e2919700',
  ],
]
async function kernel() {
  const { instance } = await WebAssembly.instantiate(
    await readFile('src/runtime/qwen36.wasm'),
  )
  return instance.exports
}
for (const [kind, block, width, digest] of rows) {
  test('Qwen3.6 embedding type ' + kind + ' matches native GGML', async () => {
    const stride = (2048 / width) * block
    const data = new Uint8Array(stride + 3).subarray(3)
    for (let i = 0; i < stride; i++) data[i] = (i * 73 + 19) % 256
    for (let j = 0, p = 0; p < stride; j++, p += block) {
      data.set(
        j === 0 ? [1, 0] : j % 2 ? [j, 148] : [151, 7],
        p + (kind === 14 ? 208 : 0),
      )
      if (kind === 13) data.set([163, 20], p + 2)
    }
    const offset = 2 ** 32 + 32768
    const layout = {
      token_embd: { dims: [2048, 17], kind, offset, bytes: stride * 17 },
    }
    const t = tensors(
      layout,
      (position, length) => {
        assert.equal(position, offset + 16 * stride)
        assert.equal(length, stride)
        return data
      },
      await kernel(),
      0,
    )
    for (const id of [-1, 17, 0.5])
      assert.throws(() => t.embedding(id), /range/)
    const x = t.embedding(16)
    assert.equal(createHash('sha256').update(x).digest('hex'), digest)
    assert.deepEqual(t.embedding(16), x)
    assert.equal(t.stats.reads, 1)
    layout.token_embd.bytes++
    assert.throws(() => t.embedding(16), /layout/)
  })
}

test('Qwen3.6 tiled projection preserves the entire WASM lookup page', async () => {
  const k = await kernel()
  const cols = 32,
    count = 16385
  const t = tensors(
    { a: { dims: [cols, count], kind: 8, offset: 0, bytes: count * 34 } },
    (pos, n) => {
      const data = new Uint8Array(n)
      for (let i = 0; i < n; i += 34) data.set([0, 60, 1], i)
      return data
    },
    k,
    0,
  )
  const page = new Uint8Array(k.memory.buffer, 0, 65536)
  const before = page.slice()
  const x = new Float32Array(cols).fill(1)
  const out = t.mat('a', x)
  assert.equal(t.stats.reads, 2)
  assert.deepEqual(out, new Float32Array(count).fill(1))
  assert.deepEqual(page, before)
})
