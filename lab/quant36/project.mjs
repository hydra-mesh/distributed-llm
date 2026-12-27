import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { experts, route } from '../../src/runtime/qwen/decoder.mjs'
import { tensors } from '../../src/runtime/qwen/tensors.mjs'

const read = (name) => readFileSync(join(process.argv[2], String(name)))
const { table, x } = JSON.parse(read('inputs.json'))
const { instance } = await WebAssembly.instantiate(
  readFileSync(new URL('../../src/distributed/kernel.wasm', import.meta.url)),
)
const t = tensors(
  table,
  (offset) => new Uint8Array(read(offset)),
  instance.exports,
  0,
)
const input = Float32Array.from(x)
const { ids, weights } = route(t.mat('blk.20.ffn_gate_inp', input))
const vectors = experts(t, 20, input, ids)
const mixed = new Float32Array(2048)
for (const [j, y] of vectors.entries())
  for (let i = 0; i < mixed.length; i++) mixed[i] += weights[j] * y[i]
console.log(
  JSON.stringify({
    ids,
    experts: vectors.map((v) => Array.from(v)),
    mixed: Array.from(mixed),
    bytes: t.stats.expertBytes + t.stats.denseBytes,
  }),
)
