import { chromium, firefox, webkit } from 'playwright'
import { createHash } from 'node:crypto'
import { serve } from './storage-site.mjs'
import assert from 'node:assert/strict'

const bytes = 2 * 1024 * 1024 + 1
const sha256 = createHash('sha256')
  .update(Buffer.alloc(bytes, 42))
  .digest('hex')
const fixture = {
  bytes,
  sha256,
  filename: 'weight.gguf',
  relatedIds: ['a'.repeat(64)],
}

async function exercise(browser, url) {
  const first = await browser.newPage()
  const second = await browser.newPage()
  await Promise.all([first.goto(url), second.goto(url)])
  await first.evaluate(async (opts) => {
    const { storage, check } = window
    check((await storage.capabilities()).available, 'OPFS unavailable')
    await new Promise((resolve, reject) => {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(1024 * 1024))
        },
      })
      storage
        .import(stream, { ...opts, progress: () => resolve() })
        .catch(reject)
    })
  }, fixture)
  await second.evaluate(async (opts) => {
    const { storage, check, expectCode } = window
    const id = opts.sha256
    check(
      (await storage.stat(id))?.state !== 'available',
      'Partial file visible',
    )
    await expectCode(storage.open(id), 'BUSY')
    await expectCode(storage.remove(id), 'BUSY')
    await expectCode(
      storage.import(new Blob([new Uint8Array(opts.bytes)]), opts),
      'BUSY',
    )
  }, fixture)
  await first.close()
  await second.waitForFunction(
    async () => !(await navigator.locks.query()).held.length,
  )
  await second.evaluate(async (opts) => {
    const { storage, check, expectCode } = window
    const { bytes, sha256: id } = opts
    const source = { read: async (offset, n) => new Uint8Array(n).fill(42) }
    const row = await storage.import(source, opts)
    check(row.id === id && row.state === 'available', 'Recovery failed')
    const network = performance.getEntriesByType('resource').length
    const original = Blob.prototype.stream
    const buffer = Blob.prototype.arrayBuffer
    Blob.prototype.stream = Blob.prototype.arrayBuffer = function () {
      throw Error('Unexpected weight read')
    }
    try {
      const inventory = []
      for await (const item of storage.list()) inventory.push(item)
      check(
        inventory.length === 1 && inventory[0].format === 'gguf',
        'Listing failed ' + JSON.stringify(inventory),
      )
      check((await storage.stat(id)).bytes === bytes, 'Bad file size')
      check(
        network === performance.getEntriesByType('resource').length,
        'Unexpected download',
      )
    } finally {
      Blob.prototype.stream = original
      Blob.prototype.arrayBuffer = buffer
    }
    await new Promise((resolve, reject) => {
      const worker = new Worker(window.workerURL)
      worker.onmessage = ({ data }) => {
        worker.terminate()
        if (String(data) !== '42,42,42,42') reject(Error('Wrong worker read'))
        else resolve()
      }
      worker.onerror = (e) => reject(Error(e.message))
      worker.postMessage(id)
    })
    window.handle = await storage.open(id)
  }, fixture)
  const third = await browser.newPage()
  await third.goto(url)
  await third.evaluate(async (id) => {
    const { storage, check, expectCode } = window
    const h = await storage.open(id)
    check(h.metadata.activeLeases >= 2, 'Missing shared locks')
    await h.close()
    await expectCode(storage.remove(id), 'BUSY')
  }, sha256)
  await second.close()
  await third.waitForFunction(
    async () => !(await navigator.locks.query()).held.length,
  )
  await third.evaluate(async (opts) => {
    const { storage, check, expectCode } = window
    const { bytes, sha256: id } = opts
    const zero = new Blob([new Uint8Array(bytes)])
    const good = new Blob([new Uint8Array(bytes).fill(42)])
    await expectCode(storage.import(zero.stream(), opts), 'INTEGRITY')
    const cancel = new AbortController()
    await expectCode(
      storage.import(good.stream(), {
        ...opts,
        signal: cancel.signal,
        progress: () => cancel.abort(),
      }),
      'CANCELLED',
    )
    const failAt = FileSystemFileHandle.prototype.createWritable
    FileSystemFileHandle.prototype.createWritable = async () => {
      throw new DOMException('Full', 'QuotaExceededError')
    }
    try {
      await expectCode(storage.import(good, opts), 'QUOTA')
    } finally {
      FileSystemFileHandle.prototype.createWritable = failAt
    }
    const h = await storage.open(id)
    const target = new Uint8Array(2)
    await h.readInto(bytes - 2, target)
    check(
      target.every((x) => x === 42),
      'Wrong bytes after failed replacement',
    )
    check(
      (await new Response(h.stream()).blob()).size === bytes,
      'Stream length mismatch',
    )
    await h.close()
    const root = await navigator.storage.getDirectory()
    const dir = await root.getDirectoryHandle('hydra-distributed-llm-v2')
    const write = async (name, blob) => {
      const w = await (await dir.getFileHandle(name)).createWritable()
      await w.write(blob)
      await w.close()
    }
    await write(id, zero)
    await expectCode(storage.open(id), 'INTEGRITY')
    await write(id + '.json', '{bad')
    check((await storage.stat(id)).state === 'incomplete', 'Malformed metadata')
    await expectCode(storage.open(id), 'INTEGRITY')
    await storage.import(good, { filename: 'weight.gguf', bytes })
    await dir.removeEntry(id)
    await expectCode(storage.open(id), 'INTEGRITY')
    await storage.remove(id)
    await storage.remove(id)
    check(!(await storage.stat(id)), 'Remove failed')
    await expectCode(storage.open(id), 'NOT_FOUND')

    // Source failure halfway through and metadata publication after a complete write.
    const fault = {
      read: async (start, n) => {
        if (start) throw Error('Interrupted remote stream')
        return new Uint8Array(n).fill(42)
      },
    }
    await expectCode(storage.import(fault, opts), 'IO')
    check(
      (await storage.stat(id)).state === 'incomplete',
      'Provider error published a file',
    )
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (this.name.endsWith('.json'))
        throw new DOMException('Full', 'QuotaExceededError')
      return failAt.apply(this, args)
    }
    try {
      await expectCode(storage.import(good, opts), 'QUOTA')
    } finally {
      FileSystemFileHandle.prototype.createWritable = failAt
    }
    await expectCode(storage.open(id), 'INTEGRITY')
    await storage.import(good, opts)

    // Check an independent lease-count model after each deterministic operation.
    let seed = 547
    const leases = []
    for (let i = 0; i < 64; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      if (seed % 3 === 0 && leases.length)
        await expectCode(storage.remove(id), 'BUSY')
      else if (leases.length && (seed % 2 === 0 || leases.length >= 6))
        await leases.pop().close()
      else leases.push(await storage.open(id, { verify: false }))
      check(
        (await storage.stat(id)).activeLeases === leases.length,
        'Lease mismatch at ' + i,
      )
    }
    await Promise.all(leases.map((h) => h.close()))
    await storage.remove(id)
    check(!(await navigator.locks.query()).held.length, 'Leaked lock')
  }, fixture)
  assert.equal(
    await third.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .some((r) => r.name.endsWith('.wasm')),
    ),
    false,
  )
}

await serve('tests/storage.html', async (url) => {
  for (const engine of [chromium, firefox, webkit]) {
    if (process.argv.length > 2 && !process.argv.includes(engine.name()))
      continue
    const browser = await engine.launchPersistentContext('', { headless: true })
    try {
      await exercise(browser, url)
      console.log(
        JSON.stringify({
          status: 'PASS',
          engine: engine.name(),
          version: browser.browser().version(),
          bytes,
        }),
      )
    } finally {
      await browser.close()
    }
  }
})
