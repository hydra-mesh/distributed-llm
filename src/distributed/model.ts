import { groups } from './manifest.ts'

export class StageError extends Error {
  readonly code:
    | 'configuration'
    | 'integrity'
    | 'protocol'
    | 'budget'
    | 'unavailable'
    | 'busy'
    | 'diverged'
  constructor(code: StageError['code'], message: string) {
    super(message)
    this.name = 'StageError'
    this.code = code
  }
}
export type Range = { start: number; end: number }
export const modelDigest =
  '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
const shared = ['token_embd.weight', 'output.weight', 'output_norm.weight']
export const width = 896,
  vocab = 151936
const scratch = 655360
/** Exact aligned GGUF spans and FP32 KV for one pinned Qwen2.5 sequence. */
export function estimateStage(
  range: Range,
  context: number,
  coordinator = false,
) {
  const { start, end } = range ?? {}
  if (
    ![start, end, context].every(Number.isInteger) ||
    start < 0 ||
    start >= end ||
    end > 24 ||
    context < 1 ||
    context > 32768 ||
    typeof coordinator !== 'boolean'
  )
    throw new StageError(
      'configuration',
      'Expected nonempty [start,end) inside 0..24 and context 1..32768',
    )
  const ids = Array.from({ length: end - start }, (_, i) => String(start + i))
  if (coordinator) ids.push(...shared)
  const spans = ids.map((id) => {
    const { offset, bytes, sha } = groups[id]
    return { id, offset, bytes, sha }
  })
  const weightBytes = spans.reduce((sum, s) => sum + s.bytes, 0)
  const kvBytes = context * 1024 * (end - start)
  const wasmBytes = Math.ceil((weightBytes + scratch) / 65536) * 65536
  return {
    start,
    end,
    context,
    coordinator,
    spans,
    weightBytes,
    kvBytes,
    wasmBytes,
    bytes: wasmBytes + kvBytes,
  }
}

type Vec = Float32Array
function norm(x: Vec, weights: Vec) {
  const scale = 1 / Math.sqrt(x.reduce((s, n) => s + n * n, 0) / width + 1e-6)
  return x.map((n, j) => n * scale * weights[j])
}
// Qwen2 uses NeoX split-half rotary pairs, base 1e6.
function rotate(x: Vec, pos: number) {
  for (let i = 0; i < 32; i++) {
    const angle = pos * 1e6 ** (-i / 32),
      c = Math.cos(angle),
      s = Math.sin(angle)
    for (let j = i; j < x.length; j += 64) {
      const a = x[j],
        b = x[j + 32]
      x[j] = a * c - b * s
      x[j + 32] = a * s + b * c
    }
  }
}

function attention(q: Vec, keys: Vec, values: Vec, pos: number) {
  const out = new Float32Array(width),
    scores = new Float32Array(pos + 1)
  for (let h = 0; h < 14; h++) {
    const base = h < 7 ? 0 : 64
    let peak = -Infinity,
      sum = 0
    for (let t = 0; t <= pos; t++) {
      let dot = 0
      for (let j = 0; j < 64; j++)
        dot += keys[t * 128 + base + j] * q[h * 64 + j]
      scores[t] = dot / 8
      peak = Math.max(peak, scores[t])
    }
    for (let t = 0; t <= pos; t++) sum += scores[t] = Math.exp(scores[t] - peak)
    for (let t = 0; t <= pos; t++) {
      const p = scores[t] / sum
      for (let j = 0; j < 64; j++)
        out[h * 64 + j] += p * values[t * 128 + base + j]
    }
  }
  return out
}

type Kernel = {
  memory: WebAssembly.Memory
  project: (...args: number[]) => void
  embedding: (w: number, y: number) => void
}
/** Allocate only this owner's matrices. JS manages attention, WASM reads quantized rows directly. */
export async function allocate(plan: ReturnType<typeof estimateStage>) {
  const response = await fetch(new URL('./kernel.wasm', import.meta.url))
  if (!response.ok) throw new StageError('unavailable', 'Missing stage kernel')
  const { instance } = await WebAssembly.instantiate(
    await response.arrayBuffer(),
  )
  const kernel = instance.exports as unknown as Kernel
  kernel.memory.grow(plan.wasmBytes / 65536)
  const buffer = kernel.memory.buffer
  const tensors = new Map<
    string,
    { addr: number; kind: number; cols: number; rows: number; stride: number }
  >()
  let offset = scratch
  for (const { id, bytes } of plan.spans) {
    for (const [name, relative, kind, cols, rows, stride] of groups[id].tensors)
      tensors.set(name, { addr: offset + relative, kind, cols, rows, stride })
    offset += bytes
  }
  const input = new Float32Array(buffer, 0, 4864)
  const output = new Float32Array(buffer, 32768, vocab)
  const vector = (name: string) => {
    const { addr, cols } = tensors.get(name)!
    return new Float32Array(buffer, addr, cols)
  }
  function project(name: string, x: Vec, bias = false) {
    const { kind, cols, rows, stride, addr } = tensors.get(name + '.weight')!
    input.set(x)
    kernel.project(kind, addr, 0, 32768, cols, rows, stride)
    const y = output.slice(0, rows)
    if (bias) {
      const b = vector(name + '.bias')
      for (let i = 0; i < rows; i++) y[i] += b[i]
    }
    return y
  }
  const layers = Array.from({ length: plan.end - plan.start }, (_, i) => {
    const p = 'blk.' + (plan.start + i) + '.'
    const keys = new Float32Array(128 * plan.context),
      values = new Float32Array(keys.length)
    return (x: Vec, pos: number) => {
      const a = norm(x, vector(p + 'attn_norm.weight'))
      const q = project(p + 'attn_q', a, true),
        k = project(p + 'attn_k', a, true)
      rotate(q, pos)
      rotate(k, pos)
      keys.set(k, 128 * pos)
      values.set(project(p + 'attn_v', a, true), 128 * pos)
      const residual = project(
        p + 'attn_output',
        attention(q, keys, values, pos),
      )
      for (let j = 0; j < width; j++) x[j] += residual[j]
      const b = norm(x, vector(p + 'ffn_norm.weight'))
      const gate = project(p + 'ffn_gate', b),
        up = project(p + 'ffn_up', b)
      const down = project(
        p + 'ffn_down',
        gate.map((v, j) => (up[j] * v) / (1 + Math.exp(-v))),
      )
      for (let j = 0; j < width; j++) x[j] += down[j]
    }
  })
  return {
    weights: new Uint8Array(buffer, scratch, plan.weightBytes),
    apply(value: number | Vec, pos: number) {
      let x: Vec
      if (typeof value === 'number') {
        const { addr, stride } = tensors.get('token_embd.weight')!
        kernel.embedding(addr + value * stride, 32768)
        x = output.slice(0, width)
      } else x = value
      for (const layer of layers) layer(x, pos)
      return x
    },
    finish(x: Vec) {
      const logits = project('output', norm(x, vector('output_norm.weight')))
      if (!logits.every(Number.isFinite))
        throw new StageError('protocol', 'Invalid logits')
      let best = 0
      for (let i = 1; i < logits.length; i++)
        if (logits[i] > logits[best]) best = i
      return best
    },
  }
}
