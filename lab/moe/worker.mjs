import { unpack, response } from './frames.mjs'
import { tensors } from './tensors.mjs'
import { decoder, experts } from './decoder.mjs'

// Single outstanding operation per worker in a fresh, isolated test room.
let t, model, mode, rank, waiter, limit, remoteCount
function request(index, x, ids = []) {
  const payload = new Uint8Array(16 + x.byteLength)
  const header = new DataView(payload.buffer)
  header.setUint32(0, index, true)
  payload[4] = ids.length
  payload.set(ids, 5)
  payload.set(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), 16)
  self.postMessage({ payload })
  return new Promise((resolve) => {
    waiter = resolve
  })
}

async function route(layer, x, ids) {
  const local = ids.filter((id) => id % 2 === 0)
  const remote = ids.filter((id) => id % 2 === 1)
  const pending = remote.length ? request(layer, x, remote) : null
  const result = experts(t, layer, x, local)
  const data = await pending
  if (data && data.length !== remote.length * 2048)
    throw Error('Bad expert reply')
  remoteCount += remote.length
  return ids.map((id) => {
    if (id % 2 === 0) return result[local.indexOf(id)]
    const i = remote.indexOf(id) * 2048
    return data.subarray(i, i + 2048)
  })
}

async function setup(o) {
  mode = o.mode
  rank = o.rank
  limit = o.file.size
  remoteCount = 0
  const { instance } = await WebAssembly.instantiate(o.wasm)
  const reader = new FileReaderSync()
  // Restrict the read surface to this owner's layer or expert ranges.
  const spans = []
  for (const [name, v] of Object.entries(o.layout)) {
    const layer = Number(name.split('.')[1])
    if (mode === "layers" && (layer >= 20) !== Boolean(rank)) continue
    if (mode === 'experts' && name.endsWith('_exps')) {
      const stride = v.bytes / 256
      for (let i = rank; i < 256; i += 2)
        spans.push([v.offset + i * stride, v.offset + (i + 1) * stride])
    } else if (!rank || mode === 'layers')
      spans.push([v.offset, v.offset + v.bytes])
  }
  spans.sort((a, b) => a[0] - b[0])
  function read(offset, n) {
    let lo = 0,
      hi = spans.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (spans[m][0] <= offset) lo = m + 1
      else hi = m
    }
    if (!lo || offset + n > spans[lo - 1][1] || offset + n > limit)
      throw Error('Read outside assignment')
    return new Uint8Array(
      reader.readAsArrayBuffer(o.file.slice(offset, offset + n)),
    )
  }
  t = tensors(o.layout, read, instance.exports, o.cache)
  t.stats.allowedBytes = spans.reduce((sum, [a, b]) => sum + b - a, 0)
  model = decoder(
    t,
    rank ? 20 : 0,
    mode === 'layers' && !rank ? 20 : 40,
    mode === 'experts' ? route : null,
  )
}

async function serve(payload) {
  if (!rank) throw Error('Unexpected request')
  const { x, i, ids } = unpack(mode, payload)
  if (mode === 'layers') return response(await model.apply(x, i))
  const n = ids.length
  const out = new Float32Array(n * 2048)
  experts(t, i, x, ids).forEach((v, j) => out.set(v, 2048 * j))
  return new Uint8Array(out.buffer)
}

async function generate({ input, count }) {
  if (rank || !input.length || count < 1 || input.length + count > 512)
    throw Error('Invalid input')
  const tokens = [],
    start = performance.now()
  let firstMs
  for (let pos = 0; tokens.length < count; pos++) {
    const h = await model.apply(t.embedding(input[pos] ?? tokens.at(-1)), pos)
    const result = mode === 'layers' ? await request(pos, h) : h
    if (result.length !== 2048) throw Error('Missing layer result')
    if (pos >= input.length - 1) {
      const id = model.finish(result)
      firstMs ??= performance.now() - start
      tokens.push(id)
      if (id === 248046) break
    }
  }
  return { tokens, firstMs, elapsedMs: performance.now() - start, remoteCount }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.reply) {
      const f = waiter
      waiter = undefined
      return f(new Float32Array(data.reply.slice().buffer))
    }
    switch (data.op) {
      case 'init':
        await setup(data)
        self.postMessage({ result: true })
        break
      case 'generate':
        self.postMessage({ result: await generate(data) })
        break
      case 'serve':
        self.postMessage({ result: await serve(data.payload) })
        break
      case 'stats':
        self.postMessage({ result: t.stats })
        break
      default:
        throw Error('Invalid operation')
    }
  } catch (e) {
    self.postMessage({ error: e.message + ' ' + e.stack })
  }
}
