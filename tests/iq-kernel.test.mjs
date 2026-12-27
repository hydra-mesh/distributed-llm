import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import reference from '../lab/serial36/iq_reference.json' with { type: 'json' }

// Independent native GGML outputs from lab/serial36/iq_reference.py.
// Recreate the packed inputs in memory. All dot products are dyadic.
test('WASM IQ projections match GGML on 1024 rows and preserve their lookup tables', async () => {
  const {
    instance: { exports: k },
  } = await WebAssembly.instantiate(
    await readFile('src/runtime/qwen36.wasm'),
  )
  const x = 65536,
    y = 131072,
    w = 196608
  assert.ok(k.memory.buffer.byteLength <= x)
  k.memory.grow(6)
  const mem = k.memory.buffer
  const tables = new Uint8Array(mem, 0, x).slice()
  assert.deepEqual(
    reference.cases.map(({ kind, cols }) => [kind, cols]),
    [16, 17, 18, 23].flatMap((kind) => [
      [kind, 512],
      [kind, 2048],
    ]),
  )
  for (const { kind, cols, rows, seed, stride, sha256 } of reference.cases) {
    let state = seed
    const next = () =>
      (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24
    const input = new Float32Array(mem, x, cols)
    for (let i = 0; i < cols; i++) input[i] = ((next() % 5) - 2) / 128
    const data = new Uint8Array(mem, w, rows * stride)
    for (let i = 0; i < data.length; i++) data[i] = next()
    const view = new DataView(mem, w, data.length)
    for (let i = 0; i < data.length; i += (stride * 256) / cols)
      view.setUint16(i, data[i] & 1 ? 0x2400 : 0xa000, true)
    k.project(kind, w, x, y, cols, rows, stride)
    const result = new Uint8Array(mem, y, rows * 4)
    assert.equal(
      createHash('sha256').update(result).digest('hex'),
      sha256,
      'GGML type ' + kind + ', columns ' + cols,
    )
    assert.deepEqual(new Uint8Array(mem, 0, x), tables)
  }
})
