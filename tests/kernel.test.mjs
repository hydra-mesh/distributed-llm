import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Independent scalar oracle for generated GGML blocks. Use dyadic scales so
// integer packing errors stand out from changes in FP32 reduction order.
function unpack(v, kind, i) {
  const scale = (p) => (v.getUint16(p, true) === 0x3800 ? 0.5 : -0.25)
  if (kind === 8) return scale(0) * v.getInt8(2 + i)
  if (kind === 6) {
    const code = (v.getUint8(6 + (i % 16)) >> (i < 16 ? 0 : 4)) & 15
    return scale(0) * (code + 16 * ((v.getUint32(2, true) >>> i) & 1) - 16)
  }
  const group = Math.floor(i / 32),
    lane = i % 32
  if (kind === 14) {
    const low =
      (v.getUint8(Math.floor(i / 128) * 64 + (i % 64)) >>
        (i % 128 < 64 ? 0 : 4)) &
      15
    const high =
      (v.getUint8(128 + Math.floor(i / 128) * 32 + lane) >> ((group % 4) * 2)) &
      3
    return (
      scale(208) * v.getInt8(192 + Math.floor(i / 16)) * (low + 16 * high - 32)
    )
  }
  let code =
    (v.getUint8((kind === 13 ? 48 : 16) + Math.floor(group / 2) * 32 + lane) >>
      ((group % 2) * 4)) &
    15
  if (kind === 13) code += 16 * ((v.getUint8(16 + lane) >> group) & 1)
  const s =
    group < 4
      ? v.getUint8(4 + group) & 63
      : (v.getUint8(group + 8) & 15) + 16 * (v.getUint8(group) >> 6)
  const m =
    group < 4
      ? v.getUint8(8 + group) & 63
      : (v.getUint8(group + 8) >> 4) + 16 * (v.getUint8(group + 4) >> 6)
  return scale(0) * s * code - scale(2) * m
}

test('SIMD quantization against scalar GGML layout, 5 kinds × 128 blocks', async () => {
  const {
    instance: { exports: k },
  } = await WebAssembly.instantiate(
    await readFile('src/distributed/kernel.wasm'),
  )
  k.memory.grow(1)
  const mem = k.memory.buffer
  const input = new Float32Array(mem, 0, 256)
  const result = new Float32Array(mem, 2048, 128)
  let seed = 8075
  const rand = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24
  for (const [kind, n, stride] of [
    [6, 32, 22],
    [8, 32, 34],
    [12, 256, 144],
    [13, 256, 176],
    [14, 256, 210],
  ]) {
    for (let i = 0; i < n; i++) input[i] = (rand() - 128) / 256
    const expected = []
    for (let row = 0; row < 128; row++) {
      const v = new DataView(mem, 4096 + row * stride, stride)
      for (let j = 0; j < stride; j++) v.setUint8(j, rand())
      for (const p of kind === 14
        ? [208]
        : kind === 12 || kind === 13
          ? [0, 2]
          : [0])
        v.setUint16(p, rand() & 1 ? 0x3800 : 0xb400, true)
      let dot = 0
      for (let j = 0; j < n; j++) dot += input[j] * unpack(v, kind, j)
      expected.push(dot)
    }
    k.project(kind, 4096, 0, 2048, n, 128, stride)
    assert.deepEqual([...result], expected, 'GGML type ' + kind)
    if (kind === 6) {
      k.embedding(4096, 8192)
      const embedding = new Float32Array(mem, 8192, 896)
      for (let j = 0; j < 896; j++)
        assert.equal(
          embedding[j],
          unpack(
            new DataView(mem, 4096 + Math.floor(j / 32) * 22, 22),
            6,
            j % 32,
          ),
        )
    }
  }
})
