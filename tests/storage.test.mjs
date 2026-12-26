import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createModelStorage,
  verifyBlob,
  StorageError,
} from '../src/storage/index.ts'
import { asStream, copy } from '../src/storage/io.ts'
import { handle } from '../src/storage/handle.ts'

const hex = (raw) => createHash('sha256').update(raw).digest('hex')
const seed = Number(process.env.STORAGE_SEED ?? process.env.SEED ?? 17321)
const runs = Number(process.env.STORAGE_RUNS ?? process.env.CASES ?? 128)
let state = seed
function random(max) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state % max
}

test('storage-only import requires no assets or inference', async () => {
  const storage = createModelStorage()
  assert.equal((await storage.capabilities()).available, false)
  await assert.rejects(storage.stat('0'.repeat(64)), { code: 'UNSUPPORTED' })
  await assert.rejects(storage.list().next(), { code: 'UNSUPPORTED' })
  for (const id of [
    '',
    null,
    false,
    {},
    NaN,
    [],
    ['0'.repeat(64)],
    'a'.repeat(63),
    '../',
    'A'.repeat(64),
    '0'.repeat(65),
  ]) {
    for (const action of ['stat', 'open', 'remove'])
      await assert.rejects(storage[action](id), { code: 'INVALID' })
  }
  for (const opts of [
    null,
    [],
    {},
    ...[0, -1, null, false, NaN, 1.5, Infinity, '1'].map((bytes) => ({
      bytes,
      filename: 'a',
    })),
    ...['', 'a/b', '\n', 'a:b', 'a?x', 'a\\b'].map((filename) => ({
      bytes: 1,
      filename,
    })),
    ...[
      { relatedIds: [null] },
      { progress: 1 },
      { url: 'a' },
      { format: 42 },
      { signal: 1 },
      { sha256: '??' },
    ].map((extra) => ({ bytes: 1, filename: 'x', ...extra })),
  ])
    await assert.rejects(storage.import(new Blob(['x']), opts), {
      code: 'INVALID',
    })
})

test('temporary verification and stream error recovery', async () => {
  const blob = new Blob(['abcd'])
  const sha256 = hex('abcd')
  await assert.rejects(verifyBlob(blob, { bytes: 5 }), { code: 'INTEGRITY' })
  await assert.rejects(verifyBlob(blob, { bytes: 4, sha256: hex('bcda') }), {
    code: 'INTEGRITY',
  })
  await assert.rejects(
    verifyBlob(blob, { bytes: 4, signal: AbortSignal.abort() }),
    { code: 'CANCELLED' },
  )
  await assert.rejects(copy(blob.stream(), { bytes: 3 }), { code: 'INTEGRITY' })
  await assert.rejects(copy(blob.stream(), { bytes: 5 }), { code: 'INTEGRITY' })
  await assert.rejects(
    copy(asStream({ read: async () => new Uint8Array(2) }, { bytes: 4 }), {
      bytes: 4,
    }),
    { code: 'INTEGRITY' },
  )
  await assert.rejects(
    copy(
      new ReadableStream({
        start(c) {
          c.enqueue('bad')
        },
      }),
      { bytes: 3 },
    ),
    { code: 'INVALID' },
  )
  assert.equal(await verifyBlob(blob, { bytes: 4, sha256 }), sha256)
})

test(
  'range, stream and digest differential seed=' + seed + ' runs=' + runs,
  async () => {
    for (let i = 0; i < runs; i++) {
      const raw = Uint8Array.from({ length: 1 + random(4096) }, () =>
        random(255),
      )
      const blob = new Blob([raw])
      const bytes = raw.length
      const sha256 = hex(raw)
      const source = {
        read: async (start, n) => raw.subarray(start, start + n),
      }
      const stream = new ReadableStream({
        start(controller) {
          let offset = 0
          while (offset < bytes) {
            const n = 1 + random(512)
            controller.enqueue(raw.slice(offset, offset + n))
            offset += n
          }
          controller.close()
        },
      })
      for (const input of [source, blob, stream])
        assert.equal(
          await copy(asStream(input, { bytes }), { bytes, sha256 }),
          sha256,
        )
      let releases = 0
      const h = handle(blob, {}, async () => {
        releases++
      })
      const start = random(bytes + 1),
        n = random(bytes - start + 1)
      const expected = raw.slice(start, start + n)
      assert.deepEqual(await h.read(start, n), expected)
      const out = new Uint8Array(n + 2).fill(99)
      assert.equal(await h.readInto(start, out.subarray(1, -1)), n)
      assert.deepEqual(out, Uint8Array.of(99, ...expected, 99))
      const streamed = await new Response(
        h.stream({ offset: start, length: n }),
      ).arrayBuffer()
      assert.deepEqual(new Uint8Array(streamed), expected)
      for (const v of [-1, null, NaN, Infinity, false, '', 0.1, {}, bytes + 1])
        await assert.rejects(h.read(v, 0), { code: 'INVALID' })
      await assert.rejects(h.read(start, bytes - start + 1), {
        code: 'INVALID',
      })
      await assert.rejects(h.read(0, bytes, { signal: AbortSignal.abort() }), {
        code: 'CANCELLED',
      })
      assert.equal((await h.blob()).size, bytes)
      await Promise.all([h.close(), h.close()])
      assert.equal(releases, 1)
      await assert.rejects(
        h.read(0, 1),
        (e) => e instanceof StorageError && e.code === 'CLOSED',
      )
    }
  },
)

test('large reads use backpressure and close fences pending pulls', async () => {
  const size = 16 * 1024 * 1024
  const blob = new Blob([new Uint8Array(size + 1)])
  const h = handle(blob, {}, async () => {})
  assert.equal((await h.read(0, size)).length, size)
  await assert.rejects(h.read(0, size + 1), { code: 'INVALID' })
  const reader = h.stream().getReader()
  assert.equal((await reader.read()).value.length, 1024 * 1024)
  const pending = h.read(0, 1)
  await h.close()
  await assert.rejects(pending, { code: 'CLOSED' })
  await assert.rejects(reader.read(), { code: 'CLOSED' })
})

test(
  'hung upstream cancel cannot hold an import forever',
  { timeout: 3000 },
  async () => {
    const controller = new AbortController()
    let cancelled = 0
    const stream = new ReadableStream({
      pull() {
        controller.abort()
      },
      cancel() {
        cancelled++
        return new Promise(() => {})
      },
    })
    await assert.rejects(
      copy(stream, { bytes: 1, signal: controller.signal }),
      { code: 'CANCELLED' },
    )
    assert.equal(cancelled, 1)
  },
)

test('coalesced writes preserve subranges on each side of the block boundary', async () => {
  const block = 1024 * 1024
  for (const size of [block - 1, block, block + 1, 3 * block + 9]) {
    const raw = Uint8Array.from({ length: size }, (_, i) => i % 251)
    const blocks = []
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(raw.subarray(0, 3))
        c.enqueue(raw.subarray(3))
        c.close()
      },
    })
    const id = await copy(
      stream,
      { bytes: size },
      {
        write(value) {
          assert.equal(value.byteLength, value.buffer.byteLength)
          blocks.push(value.slice())
        },
        async close() {},
      },
    )
    assert.equal(id, hex(raw))
    assert.equal(blocks.length, Math.ceil(size / block))
    assert.deepEqual(new Uint8Array(await new Blob(blocks).arrayBuffer()), raw)
  }
})
