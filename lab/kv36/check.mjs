import { kvHistory } from '../../src/runtime/qwen/decoder.mjs'
import layout from '../../src/runtime/qwen/layout.mjs'

function check(condition, message) {
  if (!condition) throw Error(message)
}
function checkFull(history, keys, values) {
  try {
    history.append(keys, values)
  } catch (e) {
    if (e.message === 'KV capacity exceeded') return
    throw e
  }
  throw Error('Overflow accepted')
}

export function validate(expectedBytes, memory = () => null) {
  const n = 131072
  const layers = Object.keys(layout)
    .filter((name) => name.endsWith('.attn_k'))
    .map((name) => Number(name.split('.')[1]))
    .sort((a, b) => a - b)

  check(
    layers.length === 10 && layers.every((layer, i) => layer === 4 * i + 3),
    'Unexpected attention layout',
  )
  for (const layer of layers) {
    for (const [suffix, rows] of [
      ['k', 512],
      ['v', 512],
      ['q', 8192],
    ]) {
      const dims = layout['blk.' + layer + '.attn_' + suffix].dims
      check(
        dims.length === 2 && dims[0] === 2048 && dims[1] === rows,
        'Unexpected attention dimensions',
      )
    }
  }
  // Different Walsh rows are orthogonal. With query amplitude 1/4 and the
  // decoder's scale 1/16, every logit must be exactly 4 (match) or 0 (other).
  const basis = Array.from({ length: 256 }, (_, r) =>
    Float32Array.from({ length: 256 }, (_, j) => {
      let v = r & j,
        sign = 1
      while (v) {
        v &= v - 1
        sign = -sign
      }
      return sign
    }),
  )
  const keyIndex = (pos, layer, group) =>
    (pos + (pos >> 8) + layer * 7 + group * 17) & 255
  const column = (pos, group) => (pos + group * 71) & 255
  const amplitude = (pos, layer, group) =>
    (pos === 0 ? n : pos === n - 1 ? -n : (pos >> 8) + 1) * (layer + group + 1)

  const scores = new Float64Array(n)
  const histories = layers.map(() => kvHistory(scores))
  const values = new Float32Array(512)
  const keys = [null, null]
  check(expectedBytes === 5 * 2 ** 30, 'Unexpected KV estimate')
  const before = memory()
  const start = performance.now()
  for (const [i, layer] of layers.entries()) {
    const history = histories[i]
    for (let pos = 0; pos < n; pos++) {
      for (let g = 0; g < 2; g++) {
        keys[g] = basis[keyIndex(pos, layer, g)]
        values[g * 256 + column(pos, g)] = amplitude(pos, layer, g)
      }
      history.append(keys, values)
      values.fill(0)
    }
    checkFull(history, keys, values)
  }
  const fillMs = performance.now() - start
  const full = memory()
  // Node's counter includes other backing stores. Allow 1 MiB GC noise.
  const delta = full && full.arrayBuffers - before.arrayBuffers
  check(
    delta === null || Math.abs(delta - expectedBytes) < 2 ** 20,
    'Incorrect live KV storage size',
  )

  // Each Walsh row occurs once in each block of 256 positions. Use closed-form
  // normalization and FP64 sparse accumulation, with no decoder math or cache.
  const denominator = (n / 256) * (Math.exp(4) + 255)
  const head = new Float32Array(256)
  const expected = new Float64Array(256)
  const magnitude = new Float64Array(256)
  const rounded = new Float32Array(256)
  const tolerance = 2e-6
  const perLayer = []
  for (const [i, layer] of layers.entries()) {
    let maxError = 0
    const started = performance.now()
    for (let h = 0; h < 16; h++) {
      const g = h >> 3
      const code = keyIndex((h & 7) === 7 ? n - 1 : h & 7, layer, g)
      const query = basis[code].map((x) => x / 4)
      head.fill(NaN)
      scores.fill(NaN)
      histories[i].attend(query, g, head)
      expected.fill(0)
      magnitude.fill(0)
      rounded.fill(0)
      for (let pos = 0; pos < n; pos++) {
        const match = code === keyIndex(pos, layer, g)
        check(
          scores[pos] === (match ? 1 : Math.exp(-4)),
          'Wrong score at position ' + pos,
        )
        const j = column(pos, g)
        const contribution =
          (amplitude(pos, layer, g) * (match ? Math.exp(4) : 1)) / denominator
        expected[j] += contribution
        magnitude[j] += Math.abs(contribution)
        rounded[j] += contribution
      }
      for (let j = 0; j < 256; j++) {
        const error =
          Math.abs(head[j] - expected[j]) / Math.max(1, magnitude[j])
        check(
          head[j] === rounded[j],
          `layer ${layer} head ${h} column ${j} FP32`,
        )
        check(
          error < tolerance,
          `layer ${layer} head ${h} column ${j} error ${error}`,
        )
        maxError = Math.max(error, maxError)
      }
    }
    perLayer.push({
      layer,
      heads: 16,
      maxError,
      checkMs: performance.now() - started,
    })
  }
  // Keep the entire set live through the last measurement.
  const after = memory()
  for (const history of histories) checkFull(history, keys, values)

  return {
    status: 'PASS',
    test: 'synthetic-kv-last-position',
    positions: n,
    expectedBytes,
    arrayBufferDelta: delta,
    scratchBytes: scores.byteLength,
    before,
    full,
    after,
    fillMs,
    tolerance,
    perLayer,
  }
}
