import pinned from './layout.mjs'
import { variantLayout } from './variants.mjs'
import { unpack, response, change, hybridReceiver } from './frames.mjs'
import { tensors } from './tensors.mjs'
import { decoder, experts } from './decoder.mjs'

// Single outstanding operation per worker in a fresh, isolated test room.
let boundary,
  local,
  context,
  reset,
  t,
  model,
  mode,
  rank,
  waiter,
  limit,
  remoteCount
let banks = 0,
  position = 0,
  assign,
  receive
function exchange(message) {
  if (waiter) throw Error('Concurrent exchange')
  return new Promise((resolve) => {
    waiter = resolve
    self.postMessage(message)
  })
}
async function reassign(pos) {
  const next = await exchange({ planAt: pos })
  const frame = change(pos, next)
  if (next === banks) return
  const ack = await exchange({ payload: frame })
  if (
    !(ack instanceof Uint8Array) ||
    ack.length !== 3 ||
    !frame.every((v, i) => ack[i] === v)
  )
    throw Error('Invalid plan acknowledgement')
  assign(pos, next)
}
async function request(index, x, ids = []) {
  const payload = new Uint8Array(16 + x.byteLength)
  const header = new DataView(payload.buffer)
  header.setUint32(0, index, true)
  payload[4] = ids.length
  payload.set(ids, 5)
  payload.set(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), 16)
  if (mode === 'hybrid') header.setUint16(14, position, true)
  const reply = await exchange({ payload })
  if (
    !(reply instanceof Uint8Array) ||
    reply.length !== 8192 * (ids.length || 1)
  )
    throw Error('Invalid reply')
  const values = new Float32Array(reply.slice().buffer)
  if (!values.every(Number.isFinite)) throw Error('Invalid values')
  return values
}

async function route(layer, x, ids) {
  if (mode === 'hybrid' || mode === 'adaptive') {
    if (layer < boundary - banks) return experts(t, layer, x, ids)
    const result = await request(layer, x, ids)
    remoteCount += ids.length
    return ids.map((_, j) => result.subarray(j * 2048, (j + 1) * 2048))
  }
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
  context = o.context ?? 512
  mode = o.mode
  o.layout ??= o.quant ? variantLayout(o.quant) : pinned
  rank = o.rank
  const base = o.fileOffset ?? 0
  limit = base + o.file.size
  const split = mode === 'layers' || mode === 'adaptive' ? (o.split ?? 20) : 20
  boundary = split
  if (
    !Number.isInteger(split) ||
    split < 1 ||
    split > 40 ||
    !Number.isSafeInteger(base) ||
    base < 0 ||
    (base && (!rank || (mode !== 'layers' && mode !== 'adaptive')))
  )
    throw Error('Invalid shard')
  remoteCount = 0
  const { instance } = await WebAssembly.instantiate(o.wasm)
  const reader = new FileReaderSync()
  // Restrict the read surface to this owner's layer or expert ranges.
  const staged = mode === 'layers' || mode === 'hybrid' || mode === 'adaptive'
  local = o.end === 40 && !rank
  const first = o.start ?? (rank ? split : 0),
    last = o.end ?? (staged && !rank ? split : 40)
  let spans
  function restrict() {
    spans = []
    for (const [name, v] of Object.entries(o.layout)) {
      const layer = Number(name.split('.')[1])
      const start =
        (mode === 'hybrid' || mode === 'adaptive') && name.endsWith('_exps')
          ? split - banks
          : split
      if (mode === 'layers') {
        if (Number.isInteger(layer) ? layer < first || layer >= last : rank)
          continue
      } else if (staged && layer >= start !== Boolean(rank)) continue
      if (mode === 'experts' && name.endsWith('_exps')) {
        const stride = v.bytes / 256
        for (let i = rank; i < 256; i += 2)
          spans.push([v.offset + i * stride, v.offset + (i + 1) * stride])
      } else if (!rank || staged) spans.push([v.offset, v.offset + v.bytes])
    }
    spans.sort((a, b) => a[0] - b[0])
  }
  restrict()
  function allowed(offset, n) {
    let lo = 0,
      hi = spans.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (spans[m][0] <= offset) lo = m + 1
      else hi = m
    }
    return (
      lo &&
      offset >= base &&
      offset + n <= spans[lo - 1][1] &&
      offset + n <= limit
    )
  }
  function read(offset, n) {
    if (!allowed(offset, n)) throw Error('Read outside assignment')
    return new Uint8Array(
      reader.readAsArrayBuffer(o.file.slice(offset - base, offset + n - base)),
    )
  }
  t = tensors(o.layout, read, instance.exports, o.cache)
  t.stats.allowedBytes = spans.reduce((sum, [a, b]) => sum + b - a, 0)
  if (o.split !== undefined) t.stats.shard = { base, bytes: o.file.size, split }
  if (mode === 'hybrid' || mode === 'adaptive') {
    receive = hybridReceiver()
    if (mode === 'hybrid') t.stats.changes = []
    assign = (pos, next) => {
      if (next === banks) return
      banks = next
      restrict()
      t.evictOutside(allowed)
      t.stats.allowedBytes = spans.reduce((sum, [a, b]) => sum + b - a, 0)
      t.stats.changes?.push({ pos, banks, allowedBytes: t.stats.allowedBytes })
    }
  }
  reset = () => {
    model = decoder(
      t,
      first,
      last,
      mode === 'experts' ||
        ((mode === 'hybrid' || mode === 'adaptive') && !rank)
        ? route
        : null,
      context,
    )
  }
  reset()
}

async function serve(payload) {
  if (!rank) throw Error('Unexpected request')
  const frame =
    mode === 'hybrid' ? receive(payload) : unpack(mode, payload, context)
  if ('banks' in frame) {
    if ((await exchange({ planAt: frame.position })) !== frame.banks)
      throw Error('Helper did not approve the plan')
    assign(frame.position, frame.banks)
    return payload.slice()
  }
  const { x, i, ids } = frame
  if (!ids.length) return response(await model.apply(x, i))
  const n = ids.length
  const out = new Float32Array(n * 2048)
  experts(t, i, x, ids).forEach((v, j) => out.set(v, 2048 * j))
  return new Uint8Array(out.buffer)
}

async function generate({ input, count, offset = 0, stream }) {
  if (rank || !input.length || count < 1 || input.length + count > context)
    throw Error('Invalid input')
  const tokens = [],
    start = performance.now()
  let firstMs
  for (let pos = offset; tokens.length < count; pos++) {
    position = pos
    if (mode === 'hybrid') await reassign(pos)
    if (mode === 'adaptive') assign(pos, await exchange({ planAt: pos }))
    const h = await model.apply(t.embedding(input[pos] ?? tokens.at(-1)), pos)
    const result =
      (mode === 'layers' && !local) || mode === 'hybrid' || mode === 'adaptive'
        ? await request(pos, h)
        : h
    if (result.length !== 2048) throw Error('Missing layer result')
    if (pos >= input.length - 1) {
      const id = model.finish(result)
      firstMs ??= performance.now() - start
      tokens.push(id)
      if (id === 248046) break
      if (stream) self.postMessage({ token: id })
    }
  }
  return { tokens, firstMs, elapsedMs: performance.now() - start, remoteCount }
}

self.onmessage = async ({ data }) => {
  try {
    if (Object.hasOwn(data, 'reply')) {
      const f = waiter
      waiter = undefined
      return f(data.reply)
    }
    if (data.reset) reset()
    switch (data.op) {
      case 'resize':
        self.postMessage({ result: t.resizeCache(data.bytes) })
        break
      case 'init':
        await setup(data)
        self.postMessage({ result: true })
        break
      case 'generate':
        self.postMessage({ result: await generate(data) })
        break
      case 'serve':
        if (mode === 'adaptive') assign(null, data.banks)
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
