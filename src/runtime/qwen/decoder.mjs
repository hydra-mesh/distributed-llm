// One causal text sequence, fixed Qwen3.6-35B-A3B UD-Q4_K_M tensor layout.
// Research reference, FP32 state. Never reuse partial state after a failed call.
import { dot } from './tensors.mjs'
const F = Float32Array
const sigmoid = (x) => 1 / (1 + Math.exp(-x))
const silu = (x) => x * sigmoid(x)

function norm(x, scale) {
  const f = 1 / Math.sqrt(dot(x, x) / x.length + 1e-6)
  return x.map((a, i) => a * f * scale[i])
}
function unit(x) {
  const f = 1 / Math.sqrt(dot(x, x) + 1e-6)
  return x.map((a) => a * f)
}
function add(x, y, scale = 1) {
  for (let i = 0; i < x.length; i++) x[i] += scale * y[i]
  return x
}
function softmax(logits) {
  const top = Math.max(...logits)
  const v = logits.map((a) => Math.exp(a - top))
  const sum = v.reduce((x, y) => x + y)
  return v.map((a) => a / sum)
}

// Gated DeltaNet. GGUF stores the repeated value heads in group-major order.
function recurrent(t, p, x, state) {
  const cur = t.mat(p + 'attn_qkv', x)
  const z = t.mat(p + 'attn_gate', x)
  const beta = t.mat(p + 'ssm_beta', x)
  const alpha = t.mat(p + 'ssm_alpha', x)
  const dt = t.vector(p + 'ssm_dt.bias'),
    a = t.vector(p + 'ssm_a')
  const conv = t.vector(p + 'ssm_conv1d')
  const weights = t.vector(p + 'ssm_norm')
  const history = (state.history ??= Array.from(
    { length: 3 },
    () => new F(cur.length),
  ))
  const matrix = (state.matrix ??= new F(32 * 128 * 128))
  const mix = cur.map((v, i) =>
    silu(
      history[0][i] * conv[4 * i] +
        history[1][i] * conv[4 * i + 1] +
        history[2][i] * conv[4 * i + 2] +
        v * conv[4 * i + 3],
    ),
  )
  history.shift()
  history.push(cur)
  const out = new F(4096)
  for (let h = 0; h < 32; h++) {
    const k0 = (h % 16) * 128
    const q = unit(mix.subarray(k0, k0 + 128))
    const k = unit(mix.subarray(2048 + k0, 2048 + k0 + 128))
    const decay = Math.exp(a[h] * Math.log1p(Math.exp(alpha[h] + dt[h])))
    const b = sigmoid(beta[h])
    const o = new F(128)
    for (let j = 0; j < 128; j++) {
      const idx = h * 128 + j,
        base = idx * 128
      let vk = 0,
        vq = 0
      for (let i = 0; i < 128; i++) vk += matrix[base + i] * k[i]
      const delta = b * (mix[4096 + idx] - decay * vk)
      for (let i = 0; i < 128; i++) {
        matrix[base + i] = decay * matrix[base + i] + delta * k[i]
        vq += matrix[base + i] * q[i]
      }
      o[j] = vq / Math.sqrt(128)
    }
    const normalized = norm(o, weights)
    for (let i = 0; i < 128; i++)
      out[h * 128 + i] = normalized[i] * silu(z[h * 128 + i])
  }
  return t.mat(p + 'ssm_out', out)
}

// Text uses equal positions on all mRoPE axes. Rotate the first 64 dimensions.
function rotary(x, pos) {
  for (let i = 0; i < 32; i++) {
    const angle = pos * 1e7 ** (-i / 32),
      c = Math.cos(angle),
      s = Math.sin(angle)
    const left = x[i],
      right = x[i + 32]
    x[i] = left * c - right * s
    x[i + 32] = left * s + right * c
  }
  return x
}
// Two KV groups. Each position stores two 256-wide keys and two values.
// Allocate at most 32 positions at a time, trimming the last page to budget.
// All heads and layers in one decoder reuse the same FP64 score workspace.
export function kvHistory(scores) {
  const pages = []
  let length = 0
  function append(keys, value) {
    if (length >= scores.length) throw Error('KV capacity exceeded')
    if (length % 32 === 0)
      pages.push(new F(Math.min(32, scores.length - length) * 1024))
    const page = pages.at(-1)
    const offset = (length % 32) * 1024
    page.set(keys[0], offset)
    page.set(keys[1], offset + 256)
    page.set(value, offset + 512)
    length++
  }

  // Preserve the original order of operations without allocating views per
  // token or spreading the entire context onto the JavaScript call stack.
  function attend(q, group, head) {
    let top = -Infinity
    for (let i = 0; i < length; i++) {
      const page = pages[i >> 5]
      const offset = (i % 32) * 1024 + group * 256
      let score = 0
      for (let j = 0; j < 256; j++) score += q[j] * page[offset + j]
      scores[i] = score / 16
      top = Math.max(top, scores[i])
    }
    let sum = 0
    for (let i = 0; i < length; i++) {
      scores[i] = Math.exp(scores[i] - top)
      sum += scores[i]
    }
    head.fill(0)
    for (let i = 0; i < length; i++) {
      const page = pages[i >> 5]
      const offset = (i % 32) * 1024 + group * 256 + 512
      const weight = scores[i] / sum
      for (let j = 0; j < 256; j++) head[j] += weight * page[offset + j]
    }
  }
  return { append, attend }
}

function attention(t, p, x, state, pos, scores) {
  const qg = t.mat(p + 'attn_q', x)
  const key = t.mat(p + 'attn_k', x),
    value = t.mat(p + 'attn_v', x)
  const history = (state.kv ??= kvHistory(scores))
  const kn = t.vector(p + 'attn_k_norm'),
    qn = t.vector(p + 'attn_q_norm')
  const keys = [0, 256].map((i) =>
    rotary(norm(key.subarray(i, i + 256), kn), pos),
  )
  history.append(keys, value)
  const out = new F(4096)
  for (let h = 0; h < 16; h++) {
    const g = h >> 3
    const q = rotary(norm(qg.subarray(h * 512, h * 512 + 256), qn), pos)
    const head = out.subarray(h * 256, (h + 1) * 256)
    history.attend(q, g, head)
    for (let i = 0; i < 256; i++) head[i] *= sigmoid(qg[h * 512 + 256 + i])
  }
  return t.mat(p + 'attn_output', out)
}

function feed(t, p, x, id) {
  const suffix = id === undefined ? '_shexp' : '_exps'
  const gate = t.mat(p + 'ffn_gate' + suffix, x, id)
  const up = t.mat(p + 'ffn_up' + suffix, x, id)
  for (let i = 0; i < up.length; i++) up[i] *= silu(gate[i])
  return t.mat(p + 'ffn_down' + suffix, up, id)
}
export function experts(t, layer, x, ids) {
  t.stats.expertCalls += ids.length
  return ids.map((id) => feed(t, 'blk.' + layer + '.', x, id))
}
export function route(logits) {
  const ids = Array.from(logits.keys())
    .sort((a, b) => logits[b] - logits[a])
    .slice(0, 8)
  return { ids, weights: softmax(ids.map((id) => logits[id])) }
}

export function decoder(t, start, end, dispatch, context = 512) {
  if (!Number.isInteger(context) || context < 1 || context > 131072)
    throw Error('Invalid decoder context')
  const scores = new Float64Array(context)
  const states = Array.from({ length: 40 }, () => ({}))
  let next = 0
  async function apply(x, pos) {
    if (pos !== next || pos >= context) throw Error('Invalid position')
    next++
    for (let i = start; i < end; i++) {
      const p = 'blk.' + i + '.'
      const a = norm(x, t.vector(p + 'attn_norm'))
      add(
        x,
        i % 4 === 3
          ? attention(t, p, a, states[i], pos, scores)
          : recurrent(t, p, a, states[i]),
      )
      const y = norm(x, t.vector(p + 'post_attention_norm'))
      const { ids, weights } = route(t.mat(p + 'ffn_gate_inp', y))
      const pending = dispatch ? dispatch(i, y, ids) : experts(t, i, y, ids)
      const shared = feed(t, p, y)
      const g = sigmoid(dot(t.vector(p + 'ffn_gate_inp_shexp'), y))
      const parts = await pending
      const sum = new F(2048)
      for (let j = 0; j < ids.length; j++) add(sum, parts[j], weights[j])
      add(x, add(sum, shared, g))
      t.stats.layerCalls++
      t.stats.sharedCalls++
    }
    if (!x.every(Number.isFinite)) throw Error('Nonfinite hidden state')
    return x
  }
  function finish(x) {
    const logits = t.mat('output', norm(x, t.vector('output_norm')))
    let best = 0
    for (let i = 1; i < logits.length; i++)
      if (logits[i] > logits[best]) best = i
    if (!logits.every(Number.isFinite)) throw Error('Nonfinite logits')
    return best
  }
  return { apply, finish }
}
