/** Compare the previous scalar K and Q5 loops with SIMD in the same V8 process. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, openSync, readSync, closeSync } from 'node:fs'
import { cpus } from 'node:os'
import { groups } from '../src/distributed/manifest.ts'
const baseline = '6ad51d1605922830726fecc34753cf2c0eb33961'
const fd = openSync(process.env.MODEL ?? '../models/q4.gguf', 'r')
const engines = [
  execFileSync('git', ['show', baseline + ':src/distributed/kernel.wasm']),
  readFileSync('src/distributed/kernel.wasm'),
].map((binary) => {
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports
  wasm.memory.grow(200)
  return wasm
})
const cases = []
for (const [id, key] of [
  [0, 'ffn_gate'],
  [0, 'ffn_down'],
  [2, 'ffn_down'],
]) {
  const s = groups[id]
  const [name, off, kind, cols, rows, stride] = s.tensors.find(([name]) =>
    name.includes(key),
  )
  const bytes = Buffer.alloc(rows * stride)
  assert.equal(
    readSync(fd, bytes, 0, bytes.length, s.offset + off),
    bytes.length,
  )
  const outputs = []
  for (const w of engines) {
    const mem = w.memory.buffer
    new Uint8Array(mem, 65536).set(bytes)
    const x = new Float32Array(mem, 0, cols)
    for (let i = 0; i < cols; i++) x[i] = Math.sin(i)
    for (let i = 0; i < 5; i++)
      w.project(kind, 65536, 0, 32768, cols, rows, stride)
    outputs.push(new Float32Array(mem, 32768, rows))
  }
  const error = Math.max(
    ...outputs[0].map((v, i) => Math.abs(v - outputs[1][i])),
  )
  assert.ok(error < 1e-5)
  const times = [[], []]
  for (let i = 0; i < 20; i++)
    for (const j of [i % 2, 1 - (i % 2)]) {
      const t = performance.now()
      engines[j].project(kind, 65536, 0, 32768, cols, rows, stride)
      times[j].push(performance.now() - t)
    }
  const nearest = (p) =>
    times.map((t) => t.toSorted((a, b) => a - b)[Math.ceil(p * t.length) - 1])
  cases.push({
    name,
    kind,
    maxAbsoluteError: error,
    medianMs: nearest(0.5),
    p95Ms: nearest(0.95),
    times,
  })
}
closeSync(fd)
console.log(
  JSON.stringify(
    { baseline, cpu: cpus()[0].model, node: process.version, cases },
    null,
    2,
  ),
)
