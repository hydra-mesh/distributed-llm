// Fixed Qwen3.6 GGUF, verified by the Node harness before opening any browser.
// Each read is of one row, one routed expert matrix, or one dense matrix tile.
const tileBytes = 20 * 1024 ** 2
// Keep the kernel's static IQ tables intact. One page each for x and y.
const page = 65536
const xBase = page
const y = xBase + page
const w = y + page
const F = Float32Array
// Finite little-endian binary16, including subnormal scales.
function half(view, p) {
  const bits = view.getUint16(p, true),
    exponent = (bits >> 10) & 31
  if (exponent === 31) throw Error('Nonfinite embedding scale')
  return (
    (bits & 32768 ? -1 : 1) *
    (exponent ? 1024 + (bits & 1023) : bits & 1023) *
    2 ** (Math.max(exponent, 1) - 25)
  )
}
export function dot(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

export function tensors(layout, read, kernel, limit) {
  // Keep a small admission window for bursts. A scan larger than the RAM
  // grant must not evict the entire preceding token's working set. Compare
  // the outgoing candidate with the coldest of eight old resident matrices.
  const recent = new Map(),
    hot = new Map(),
    frequency = new Map(),
    dense = new Map()
  let recentBytes = 0,
    accesses = 0
  const stats = {
    denseBytes: 0,
    expertBytes: 0,
    hitBytes: 0,
    cacheBytes: 0,
    cacheLimitBytes: limit,
    bypassBytes: 0,
    peakCacheBytes: 0,
    reads: 0,
    expertCalls: 0,
    sharedCalls: 0,
    layerCalls: 0,
  }
  kernel.memory.grow((w + tileBytes) / page)
  const mem = kernel.memory.buffer
  const scratch = new Uint8Array(mem, w, tileBytes)
  function count(offset) {
    // At most one key per routed matrix in the fixed layout (30,720).
    // Decay to follow changing routing and eventually forget cold misses.
    if (++accesses === 8192) {
      accesses = 0
      for (const [key, n] of frequency) {
        if (n < 2) frequency.delete(key)
        else frequency.set(key, n >>> 1)
      }
    }
    frequency.set(offset, (frequency.get(offset) ?? 0) + 1)
  }
  function remove(store, key) {
    const data = store.get(key)
    store.delete(key)
    stats.cacheBytes -= data.length
    if (store === recent) recentBytes -= data.length
    return data
  }
  function victim() {
    let key,
      minimum = Infinity,
      sampled = 0
    for (const k of hot.keys()) {
      const n = frequency.get(k) ?? 0
      if (n < minimum) {
        key = k
        minimum = n
      }
      if (++sampled === 8) break
    }
    return key
  }
  function admit(offset, data) {
    if (data.length > limit) {
      stats.bypassBytes += data.length
      return
    }
    recent.set(offset, data)
    recentBytes += data.length
    stats.cacheBytes += data.length
    // Keep at least the last matrix, even with a tiny grant.
    while (recent.size > 1 && recentBytes > limit / 20) {
      const key = recent.keys().next().value
      const candidate = remove(recent, key)
      while (hot.size && stats.cacheBytes + candidate.length > limit) {
        const old = victim()
        if ((frequency.get(key) ?? 0) <= (frequency.get(old) ?? 0)) break
        remove(hot, old)
      }
      if (stats.cacheBytes + candidate.length <= limit) {
        hot.set(key, candidate)
        stats.cacheBytes += candidate.length
      } else stats.bypassBytes += candidate.length
    }
    // A larger incoming matrix may need space even after rejecting a candidate.
    while (stats.cacheBytes > limit) remove(hot, victim())
    stats.peakCacheBytes = Math.max(stats.peakCacheBytes, stats.cacheBytes)
  }
  function resizeCache(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > 2 ** 31)
      throw Error('Invalid expert cache budget')
    limit = stats.cacheLimitBytes = bytes
    while (recent.size && stats.cacheBytes > limit)
      remove(recent, recent.keys().next().value)
    while (stats.cacheBytes > limit) remove(hot, victim())
    if (!limit) frequency.clear()
    return stats.cacheBytes
  }
  resizeCache(limit)
  function get(offset, size, routed = false) {
    if (routed && limit) count(offset)
    const store = routed ? (hot.has(offset) ? hot : recent) : dense
    const prev = store.get(offset)
    if (prev) {
      if (prev.length !== size) throw Error('Span collision')
      if (routed) {
        store.delete(offset)
        store.set(offset, prev)
        stats.hitBytes += size
      }
      return prev
    }
    const data = read(offset, size)
    if (data.length !== size) throw Error('Short read')
    stats.reads++
    if (!routed) {
      stats.denseBytes += size
      dense.set(offset, data)
    } else {
      stats.expertBytes += size
      admit(offset, data)
    }
    return data
  }
  function vector(name) {
    const t = layout[name]
    if (t.kind !== 0) throw Error('Expected f32 ' + name)
    const buf = get(t.offset, t.bytes)
    return new F(buf.buffer, buf.byteOffset, t.bytes / 4)
  }
  function mat(name, x, expert) {
    const {
      dims: [cols, rows, n],
      kind,
      offset,
      bytes,
    } = layout[name]
    if (
      cols !== x.length ||
      cols * 4 > page ||
      Boolean(n) !== (expert !== undefined) ||
      (n && !(Number.isInteger(expert) && expert >= 0 && expert < n))
    )
      throw Error('Invalid projection ' + name)
    const out = new F(rows)
    if (kind === 0) {
      const data = vector(name)
      for (let i = 0; i < rows; i++)
        out[i] = dot(x, data.subarray(i * cols, (i + 1) * cols))
      return out
    }
    if (![8, 12, 13, 14, 16, 17, 18, 23].includes(kind))
      throw Error('Unsupported quantization')
    const stride = bytes / (n ?? 1) / rows
    if (!Number.isSafeInteger(stride) || stride < 1 || stride > tileBytes)
      throw Error('Invalid projection stride')
    const start = offset + (expert ?? 0) * rows * stride
    const tile = Math.min(page / 4, Math.floor(tileBytes / stride))
    new F(mem, xBase, cols).set(x)
    for (let i = 0; i < rows; i += tile) {
      const count = Math.min(tile, rows - i)
      scratch.set(get(start + i * stride, count * stride, !!n))
      kernel.project(kind, w, xBase, y, cols, count, stride)
      out.set(new F(mem, y, count), i)
    }
    return out
  }
  function embedding(id) {
    const {
      dims: [cols, rows],
      offset,
      bytes,
      kind,
    } = layout.token_embd
    if (!Number.isInteger(id) || id < 0 || id >= rows)
      throw Error('Token out of range')
    const stride = bytes / rows
    const block = kind === 8 ? 34 : kind === 13 ? 176 : kind === 14 ? 210 : 0
    const width = kind === 8 ? 32 : 256
    if (!block || cols % width || stride !== (cols / width) * block)
      throw Error('Invalid embedding layout')
    const data = get(offset + id * stride, stride)
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const x = new F(cols)
    for (let p = 0, j = 0; p < stride; p += block, j += width) {
      if (kind === 8) {
        const d = half(view, p)
        for (let k = 0; k < 32; k++) x[j + k] = view.getInt8(p + 2 + k) * d
      } else if (kind === 13) {
        // Q5_K: eight groups of 32 with 6-bit scale/minimum and one
        // separate high bit per value in the shared 32-byte plane.
        const d = half(view, p),
          min = half(view, p + 2)
        for (let g = 0; g < 8; g++) {
          const s = p + 4 + g
          const a = data[s],
            b = data[s + 4]
          const scale =
            d * (g < 4 ? a & 63 : (b & 15) | ((data[s - 4] >> 6) << 4))
          const shift = min * (g < 4 ? b & 63 : (b >> 4) | ((a >> 6) << 4))
          for (let k = 0; k < 32; k++) {
            const pair = data[p + 48 + 32 * (g >> 1) + k]
            const low = (pair >> ((g & 1) * 4)) & 15
            const high = (data[p + 16 + k] >> g) & 1
            x[j + 32 * g + k] = scale * (low + 16 * high) - shift
          }
        }
      } else {
        // Q6_K: two halves of four 32-value groups. Signed scales
        // change every 16 values. Each code has a 4-bit and a 2-bit part.
        const d = half(view, p + 208)
        for (let k = 0; k < 256; k++) {
          const group = (k >> 5) & 3
          const low = data[p + 64 * (k >> 7) + (k & 63)] >> ((group >> 1) * 4)
          const high = data[p + 128 + 32 * (k >> 7) + (k & 31)] >> (group * 2)
          const code = (low & 15) + 16 * (high & 3) - 32
          x[j + k] = d * view.getInt8(p + 192 + (k >> 4)) * code
        }
      }
    }
    return x
  }
  function evictOutside(allowed) {
    for (const store of [recent, hot]) {
      for (const [offset, data] of store)
        if (!allowed(offset, data.length)) remove(store, offset)
    }
    frequency.clear()
  }
  return { embedding, mat, vector, stats, evictOutside, resizeCache }
}
