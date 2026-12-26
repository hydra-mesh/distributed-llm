// Fixed Stories260K layout. See weights/LICENSE and README for provenance.
import { hashes } from './hashes.ts'

export async function asset(name: string, signal?: AbortSignal) {
  const response = await fetch(
    new URL(`./weights/${name}.bin`, import.meta.url),
    { signal },
  )
  if (!response.ok) throw Error('Shard fetch failed: ' + response.status)
  const data = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (
    Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !==
    hashes[name]
  )
    throw Error('Shard integrity failure')
  return data
}

type Vec = Float32Array
function project(w: Vec, x: Vec) {
  const y = new Float32Array(w.length / x.length)
  for (let r = 0, i = 0; r < y.length; r++) {
    let value = 0
    for (let j = 0; j < x.length; j++) value += w[i++] * x[j]
    y[r] = value
  }
  return y
}

function norm(w: Vec, x: Vec) {
  const scale = 1 / Math.sqrt(x.reduce((s, v) => s + v * v, 0) / 64 + 1e-5)
  return x.map((v, i) => v * w[i] * scale)
}

function rotate(x: Vec, position: number) {
  for (let i = 0; i < x.length; i += 2) {
    const theta = position * 1e4 ** (-(i % 8) / 8)
    const a = x[i],
      b = x[i + 1]
    x[i] = a * Math.cos(theta) - b * Math.sin(theta)
    x[i + 1] = a * Math.sin(theta) + b * Math.cos(theta)
  }
}

// Eight query heads share four KV heads. One head contains eight values.
function attention(q: Vec, keys: Vec, values: Vec, pos: number) {
  const result = new Float32Array(64)
  const scores = new Float32Array(pos + 1)
  for (let h = 0; h < 8; h++) {
    const start = Math.floor(h / 2) * 8
    let peak = -Infinity
    for (let t = 0; t <= pos; t++) {
      let dot = 0
      for (let k = 0; k < 8; k++) dot += keys[t * 32 + start + k] * q[h * 8 + k]
      scores[t] = dot / Math.sqrt(8)
      peak = Math.max(peak, scores[t])
    }
    let sum = 0
    for (let t = 0; t <= pos; t++) sum += scores[t] = Math.exp(scores[t] - peak)
    for (let t = 0; t <= pos; t++) {
      const p = scores[t] / sum
      for (let k = 0; k < 8; k++)
        result[h * 8 + k] += p * values[t * 32 + start + k]
    }
  }
  return result
}

/** Allocate one block and its own 512-position FP32 KV state. */
export async function layer(id: number) {
  const data = await asset(String(id))
  let offset = 0
  function tensor(size: number) {
    const w = new Float32Array(data, offset, size)
    offset += size * 4
    return w
  }
  const att = tensor(64),
    query = tensor(4096),
    key = tensor(2048),
    value = tensor(2048)
  const out = tensor(4096),
    ffn = tensor(64),
    gate = tensor(11008),
    down = tensor(11008),
    up = tensor(11008)
  const keys = new Float32Array(512 * 32),
    values = new Float32Array(512 * 32)
  function apply(x: Vec, pos: number) {
    const a = norm(att, x)
    const q = project(query, a),
      k = project(key, a)
    rotate(q, pos)
    rotate(k, pos)
    keys.set(k, 32 * pos)
    values.set(project(value, a), 32 * pos)
    const residual = project(out, attention(q, keys, values, pos))
    for (let i = 0; i < 64; i++) x[i] += residual[i]
    const b = norm(ffn, x)
    const u = project(up, b)
    const update = project(
      down,
      project(gate, b).map((v, i) => (v * u[i]) / (1 + Math.exp(-v))),
    )
    for (let i = 0; i < 64; i++) x[i] += update[i]
  }
  return {
    id,
    weightBytes: data.byteLength,
    kvBytes: keys.byteLength + values.byteLength,
    apply,
  }
}

/** Tied embedding and classification weights stay with the coordinator. */
export async function head(signal: AbortSignal) {
  const [data, tok] = await Promise.all([
    asset('head', signal),
    asset('tok', signal),
  ])
  const embed = new Float32Array(data, 0, 512 * 64)
  const final = new Float32Array(data, embed.byteLength)
  const view = new DataView(tok)
  let offset = 4
  const decoder = new TextDecoder()
  const vocab = Array.from({ length: 512 }, () => {
    const len = view.getUint32(offset + 4, true)
    offset += 8 + len
    return decoder.decode(new Uint8Array(tok, offset - len, len))
  })
  return {
    weightBytes: data.byteLength,
    decode: (id: number) => vocab[id].replaceAll('<0x0A>', '\n'),
    start: (id: number) => embed.slice(id * 64, id * 64 + 64),
    finish: (x: Vec) => {
      const logits = project(embed, norm(final, x))
      if (!logits.every(Number.isFinite)) throw Error('Nonfinite logits')
      return logits.indexOf(Math.max(...logits))
    },
  }
}
