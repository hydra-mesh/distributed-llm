// Fixed Qwen3.6 GGUF, verified by the Node harness before opening any browser.
// Each read is of one row, one routed expert matrix, or one dense matrix tile.
const tileBytes = 20 * 1024 ** 2
const w = 131072
const y = 65536
const F = Float32Array
export function dot(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

export function tensors(layout, read, kernel, limit) {
  const cache = new Map(),
    dense = new Map()
  const stats = {
    denseBytes: 0,
    expertBytes: 0,
    hitBytes: 0,
    cacheBytes: 0,
    peakCacheBytes: 0,
    reads: 0,
    expertCalls: 0,
    sharedCalls: 0,
    layerCalls: 0,
  }
  kernel.memory.grow((w + tileBytes) / 65536)
  const mem = kernel.memory.buffer
  const scratch = new Uint8Array(mem, w)
  function get(offset, size, routed = false) {
    const store = routed ? cache : dense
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
      if (size <= limit) {
        while (stats.cacheBytes + size > limit) {
          const key = store.keys().next().value
          stats.cacheBytes -= store.get(key).length
          store.delete(key)
        }
        store.set(offset, data)
        stats.cacheBytes += size
        stats.peakCacheBytes = Math.max(stats.peakCacheBytes, stats.cacheBytes)
      }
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
      cols * 4 > y ||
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
    if (![8, 12, 13, 14].includes(kind)) throw Error('Unsupported quantization')
    const stride = bytes / (n ?? 1) / rows
    const start = offset + (expert ?? 0) * rows * stride
    const tile = Math.min(y / 4, Math.floor(tileBytes / stride))
    new F(mem, 0, cols).set(x)
    for (let i = 0; i < rows; i += tile) {
      const count = Math.min(tile, rows - i)
      scratch.set(get(start + i * stride, count * stride, !!n))
      kernel.project(kind, w, 0, y, cols, count, stride)
      out.set(new F(mem, y, count), i)
    }
    return out
  }
  function embedding(id) {
    const t = layout.token_embd
    if (!Number.isInteger(id) || id < 0 || id >= t.dims[1] || t.kind !== 8)
      throw Error('Token out of range')
    const stride = t.bytes / t.dims[1]
    const data = get(t.offset + id * stride, stride)
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const x = new F(t.dims[0])
    for (let p = 0, j = 0; p < stride; p += 34) {
      const bits = view.getUint16(p, true),
        exponent = (bits >> 10) & 31
      const scale =
        (bits & 32768 ? -1 : 1) *
        (exponent ? 1024 + (bits & 1023) : bits & 1023) *
        2 ** (Math.max(exponent, 1) - 25)
      for (let k = 0; k < 32; k++) x[j++] = view.getInt8(p + 2 + k) * scale
    }
    return x
  }
  function evictOutside(allowed) {
    for (const [offset, data] of cache) {
      if (!allowed(offset, data.length)) {
        stats.cacheBytes -= data.length
        cache.delete(offset)
      }
    }
  }
  return { embedding, mat, vector, stats, evictOutside }
}
