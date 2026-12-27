import test from 'node:test'
import assert from 'node:assert/strict'
import { executeTransfers } from '../src/advisor/transfer.ts'

const part = { sha256: 'f'.repeat(64), part: 2, bytes: 5, from: 'A', to: 'B' }
const bytes = Uint8Array.of(7, 8, 2, 1, 0)
function fixture() {
  const log = []
  const published = new Map([['A', bytes]])
  const host = {
    async read(t, offset, length, signal) {
      signal.throwIfAborted()
      log.push(['read', t.from, offset, length])
      return published.get(t.from ?? 'A').subarray(offset, offset + length)
    },
    async stage(t) {
      log.push(['stage', t.to])
      const data = new Uint8Array(t.bytes)
      return {
        async write(offset, chunk) {
          data.set(chunk, offset)
        },
        async verify() {
          log.push(['verify', t.to])
          return data.every((v, i) => v === bytes[i])
        },
        async commit() {
          log.push(['commit', t.to])
          published.set(t.to, data)
        },
        async abort() {
          log.push(['abort', t.to])
        },
      }
    },
  }
  return { host, log, published }
}

test('internet seed is verified and committed before forwarding in bounded chunks', async () => {
  const { host, log, published } = fixture()
  const plan = [
    { ...part, from: null },
    { ...part, from: 'B', to: 'C' },
  ]
  const result = executeTransfers(plan, host, {
    chunkBytes: 2,
    allowInternet: true,
  })
  plan[1].to = 'D'
  const committed = await result
  assert.equal(committed[1].to, 'C')
  assert.deepEqual(published.get('C'), bytes)
  assert.deepEqual(log, [
    ['stage', 'B'],
    ['read', null, 0, 2],
    ['read', null, 2, 2],
    ['read', null, 4, 1],
    ['verify', 'B'],
    ['commit', 'B'],
    ['stage', 'C'],
    ['read', 'B', 0, 2],
    ['read', 'B', 2, 2],
    ['read', 'B', 4, 1],
    ['verify', 'C'],
    ['commit', 'C'],
  ])
})

test('validate entire plan before allocating or contacting any source', async () => {
  const { host, log } = fixture()
  for (const invalid of [
    { from: null },
    { sha256: 'bad' },
    { part: -1 },
    { bytes: 0 },
    { from: 'C' },
    { to: 'B' },
    { bytes: 7 },
  ])
    await assert.rejects(
      executeTransfers([part, { ...part, to: 'C', ...invalid }], host),
    )
  for (const chunkBytes of [0, 1.1, 1048577])
    await assert.rejects(executeTransfers([part], host, { chunkBytes }))
  await assert.rejects(
    executeTransfers([part], host, { signal: AbortSignal.abort() }),
  )
  assert.deepEqual(log, [])
})

test('short, excessive, corrupted or missing peer response cannot be published', async () => {
  for (const answer of [
    bytes.slice(1),
    new Uint8Array(6),
    new Uint8Array(5),
    undefined,
  ]) {
    const { host, log, published } = fixture()
    host.read = async () => {
      if (!answer) throw Error('Disconnected')
      return answer
    }
    await assert.rejects(executeTransfers([part, { ...part, to: 'C' }], host))
    assert.deepEqual(log.at(-1), ['abort', 'B'])
    assert.equal(published.size, 1)
  }
})

test('cancellation during second verification preserves first commit and discards second', async () => {
  const { host, log, published } = fixture()
  const controller = new AbortController()
  const stage = host.stage
  host.stage = async (t) => {
    const sink = await stage(t)
    if (t.to === 'C')
      sink.verify = async () => {
        controller.abort(Error('Cancelled'))
        return true
      }
    return sink
  }
  await assert.rejects(
    executeTransfers([part, { ...part, to: 'C' }], host, {
      signal: controller.signal,
    }),
    /Cancelled/,
  )
  assert.deepEqual(log.at(-1), ['abort', 'C'])
  assert.deepEqual([...published.keys()], ['A', 'B'])
})

test('report both the failed commit and failed discard', async () => {
  const { host } = fixture()
  const stage = host.stage
  host.stage = async (t) => ({
    ...(await stage(t)),
    async commit() {
      throw Error('Quota')
    },
    async abort() {
      throw Error('Disk')
    },
  })
  await assert.rejects(executeTransfers([part], host), (e) => {
    assert.deepEqual(
      e.errors.map((err) => err.message),
      ['Quota', 'Disk'],
    )
    return true
  })
})
