// Laboratory link for trusted, matched wllama 4.1.0 instances only.
const OPEN = 1, DATA = 2, CLOSE = 3
const HEADER = 12, LIMIT = 128 * 1024
const CONNECTION = 0, CLOSED = 1, ACCEPTED = 6, FAILED = 7
const MAX_IDLE = 30000

/** Count ggml commands without retaining tensor data, across arbitrary packet boundaries. */
export function parser(commands) {
  const b = new Uint8Array(9)
  let used = 0, skip = 0
  return data => {
    let i = 0
    while (i < data.length) {
      if (skip) {
        const n = Math.min(skip, data.length - i)
        skip -= n
        i += n
      } else {
        b[used++] = data[i++]
        if (used === 9) {
          const key = b[0]
          skip = Number(new DataView(b.buffer).getBigUint64(1, true))
          const total = commands[key] ??= {count:0, bytes:0}
          total.count++
          total.bytes += skip + 9
          used = 0
        }
      }
    }
  }
}

/** Relay one side of wllama's synchronous byte stream. One request in flight per direction. */
export function bridge(room, target, sab, client, lease) {
  const capacity = (sab.byteLength - 64) / 2
  if (capacity !== 2 ** 24 || !/^[a-f0-9]{32}$/.test(lease)) throw Error('Unsupported ring or lease')
  const h = new Int32Array(sab, 0, 16)
  const tx = client ? 2 : 4
  const rx = client ? 4 : 2
  const buffer = i => new Uint8Array(sab, 64 + (i === 4 ? capacity : 0), capacity)
  const outgoing = buffer(tx), incoming = buffer(rx)
  const stats = {bytes: 0, received: 0, receivedFrames: 0, commands: {}, dataFrames: 0, requests: 0, requestMs: 0, error: null}
  const count = parser(stats.commands)
  const signal = new AbortController()
  const topic = 'ggml/' + lease
  const read = i => Atomics.load(h, i)
  function write(i, n) {
    Atomics.store(h, i, n)
    Atomics.notify(h, i)
  }
  async function wait(i, current) {
    if (signal.signal.aborted || read(FAILED)) throw Error('Bridge terminated')
    await Atomics.waitAsync(h, i, current, 100).value
  }
  let session = 0, sequence = 0, expected = 0, receiving = false
  function fail(error) {
    if (!signal.signal.aborted) {
      stats.error = String(error)
      stop()
    }
  }
  function stop() {
    unsubscribe()
    signal.abort()
    write(FAILED, 1)
    for (let i = 0; i <= ACCEPTED; i++) Atomics.notify(h, i)
  }
  // Ack only after bytes have entered the destination ring. Duplicates are fatal.
  const unsubscribe = room.handleRequest(topic, async ({peerId, data}) => {
    if (peerId !== target) throw Error('Unexpected peer')
    try {
      if (receiving || !(data instanceof Uint8Array) || data.length < HEADER || data.length > LIMIT)
        throw Error('Malformed frame')
      receiving = true
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const op = view.getUint32(0), conn = view.getUint32(4)
      if (view.getUint32(8) !== expected++) throw Error('Stale sequence')
      if (!client && op === OPEN && conn === session + 1 && data.length === HEADER) {
        session = conn
        write(CONNECTION, session)
        while (read(ACCEPTED) !== session) await wait(ACCEPTED, session - 1)
      } else if (conn !== session || !session) throw Error('Wrong connection')
      else if (!client && op === CLOSE && data.length === HEADER) write(CLOSED, session)
      else if (op === DATA && data.length > HEADER && read(CLOSED) !== session) {
        const head = read(rx), n = data.length - HEADER, pos = head & (capacity - 1)
        if (pos + n > capacity) throw Error('Unaligned frame')
        for (;;) {
          const tail = read(rx + 1)
          if (((head - tail) | 0) <= capacity - n) break
          await wait(rx + 1, tail)
        }
        stats.received += n
        stats.receivedFrames++
        incoming.set(data.subarray(HEADER), pos)
        write(rx, head + n)
      } else throw Error('Unexpected operation')
      return expected
    } catch (error) {
      fail(error)
      throw error
    } finally { receiving = false }
  })
  async function send(op, offset = 0, length = 0) {
    const frame = new Uint8Array(HEADER + length)
    const view = new DataView(frame.buffer)
    view.setUint32(0, op)
    view.setUint32(4, session)
    view.setUint32(8, sequence++)
    frame.set(outgoing.subarray(offset, offset + length), HEADER)
    if (client && length) count(frame.subarray(HEADER))
    const before = performance.now()
    const ack = await room.request(topic, frame, {target, signal: signal.signal, timeoutMs: MAX_IDLE})
    if (ack !== sequence) throw Error('Unexpected acknowledgement')
    stats.requestMs += performance.now() - before
    stats.requests++
    stats.bytes += length
    if (length) stats.dataFrames++
  }
  async function pump() {
    let closed = 0
    while (!signal.signal.aborted) {
      const conn = read(CONNECTION)
      if (client && conn > session) {
        if (session > closed) await send(CLOSE)
        session = conn
        await send(OPEN)
        for (let i = 2; i <= 5; i++) write(i, 0)
        write(ACCEPTED, session)
      } else if (!session || closed === session || read(ACCEPTED) !== session) {
        await wait(CONNECTION, conn)
      } else {
        const head = read(tx), tail = read(tx + 1)
        if (tail !== head) {
          const pos = tail & (capacity - 1)
          const n = Math.min((head - tail) | 0, capacity - pos, LIMIT - HEADER)
          const id = session
          await send(DATA, pos, n)
          if (id === session) write(tx + 1, tail + n)
        } else if (read(CLOSED) === session) {
          if (client) await send(CLOSE)
          closed = session
        } else await wait(tx, head)
      }
    }
  }
  pump().catch(fail)
  return {stats, stop}
}
