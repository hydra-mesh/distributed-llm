import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decoder, kvHistory } from '../src/runtime/qwen/decoder.mjs'
import { dot } from '../src/runtime/qwen/tensors.mjs'

test('decoder enforces sequential positions and negotiated context', async () => {
  for (const bad of [0, -1, 0.1, NaN, 131073])
    assert.throws(() => decoder({}, 0, 0, null, bad), /context/)
  const x = Float32Array.of(1)
  for (const limit of [undefined, 131072]) {
    const model = decoder({}, 0, 0, null, limit)
    await assert.rejects(model.apply(x, 1), /position/)
    const n = limit ?? 512
    for (let pos = 0; pos < n; pos++) await model.apply(x, pos)
    await assert.rejects(model.apply(x, n), /position/)
  }
})

test('paged attention preserves exact FP32 output across pages and KV groups', () => {
  const scores = new Float64Array(513)
  const history = kvHistory(scores)
  const rows = []
  const vector = (n, seed) =>
    Float32Array.from({ length: n }, (_, j) => Math.sin(j * 1.7 + seed))
  const head = new Float32Array(256)
  for (let pos = 0; pos < scores.length; pos++) {
    const keys = [vector(256, pos), vector(256, -pos)]
    const value = vector(512, pos * 2)
    rows.push({ keys, value })
    history.append(keys, value)
    if (![0, 31, 32, 511, 512].includes(pos)) continue
    for (const g of [0, 1]) {
      const q = vector(256, g + 0.25)
      const logits = rows.map((row) => dot(q, row.keys[g]) / 16)
      const top = Math.max(...logits)
      const weights = logits.map((s) => Math.exp(s - top))
      const sum = weights.reduce((a, b) => a + b)
      const expected = new Float32Array(256)
      rows.forEach((row, i) => {
        for (let j = 0; j < 256; j++)
          expected[j] += (weights[i] / sum) * row.value[g * 256 + j]
      })
      history.attend(q, g, head)
      assert.deepEqual(head, expected)
    }
  }
  assert.throws(() => history.append([], []), /capacity/)
})

// One full layer's storage (512 MiB) and one actual attention head at the
// last position. No weights or full-model inference are needed.
test(
  '131072-position attention retains first and last values',
  {
    skip: process.env.QWEN36_LONG !== '1',
  },
  () => {
    const n = 131072
    const history = kvHistory(new Float64Array(n))
    const q = new Float32Array(256)
    const value = new Float32Array(512)
    const keys = [q, q]
    for (let i = 0; i < n; i++) {
      value[256] = i === 0 ? 1 : 0
      value[511] = i === n - 1 ? 1 : 0
      value[300] = 1
      history.append(keys, value)
    }
    const head = new Float32Array(256)
    history.attend(q, 1, head)
    assert.equal(head[0], 1 / n)
    assert.equal(head[255], 1 / n)
    assert.equal(head[44], 1)
  },
)
