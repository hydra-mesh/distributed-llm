import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLocal, LocalError } from '../src/local/index.ts'
import { settings, request } from '../src/local/options.ts'

const model = new Blob(['GGUF', new Uint8Array(20)])
const invalid = (e) => e instanceof LocalError && e.code === 'INVALID'

test('seeded public configuration boundary and explicit zero values', async () => {
  let seed = Number(process.env.LOCAL_SEED ?? process.env.SEED ?? 8128)
  const random = (xs) =>
    xs[(seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % xs.length]
  for (
    let i = 0;
    i < Number(process.env.LOCAL_CASES ?? process.env.CASES ?? 500);
    i++
  ) {
    const field = random([
      'gpuLayers',
      'threads',
      'workers',
      'contextSize',
      'batchSize',
      'microBatchSize',
      'maxModelBytes',
      'timeoutMs',
    ])
    const bad = random([
      -1,
      -0.5,
      NaN,
      null,
      Infinity,
      Symbol('bad'),
      1n,
      '4',
      {},
      [],
      true,
      Number.MAX_SAFE_INTEGER + 1,
    ])
    await assert.rejects(
      loadLocal({ model, [field]: bad }),
      invalid,
      'seed ' + seed + ' ' + field,
    )
    const temp = random([0, 1.3, 9.99])
    const result = request(
      { prompt: '𓆉', temperature: temp, seed: 0, cache: false },
      2048,
    )
    assert.equal(result.temperature, temp)
    assert.equal(result.cache, false)
    assert.equal(result.seed, 0)
  }
  assert.equal(settings({ model, backend: 'auto', gpuLayers: 0 }).gpuLayers, 0)
  for (const options of [
    null,
    {},
    [],
    { model: [] },
    { model, backend: 'cuda' },
    { model, workers: 1 },
    { model, backend: 'webgpu', gpuLayers: 0 },
    { model, unknown: true },
    { model, batchSize: 32, microBatchSize: 33 },
  ])
    await assert.rejects(loadLocal(options), invalid)
  await assert.rejects(loadLocal({ model, maxModelBytes: 23 }), {
    code: 'BUDGET',
  })
  await assert.rejects(loadLocal({ model, signal: AbortSignal.abort() }), {
    code: 'CANCELLED',
  })
})

import { registerHooks } from 'node:module'

/** Fake the worker URL loader only. All lifecycle control runs through the public session. */
function fakeWorker(t) {
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (name === './runtime.js?worker&url')
        return {
          url: 'data:text/javascript,export default "runtime.js"',
          shortCircuit: true,
        }
      return next(name, ctx)
    },
  })
  t.after(() => hooks.deregister())
  const workers = []
  const original = globalThis.Worker
  t.after(() => {
    globalThis.Worker = original
  })
  globalThis.Worker = class {
    terminated = 0
    constructor() {
      workers.push(this)
    }
    emit(data) {
      this.onmessage({ data })
    }
    terminate() {
      this.terminated++
    }
    postMessage({ type, settings, id, request }) {
      if (type === 'load')
        queueMicrotask(() =>
          this.emit({ type: 'ready', config: { ...settings, buffers: [] } }),
        )
      if (type === 'cancel')
        queueMicrotask(() =>
          this.emit({ type: 'error', id, code: 'CANCELLED' }),
        )
      if (type === 'generate' && request.prompt === 'broken')
        throw Error('postMessage')
      if (type === 'generate' && request.prompt !== 'hang')
        queueMicrotask(() => this.emit({ type: 'chunk', id, text: 'fresh' }))
    }
  }
  return workers
}

test('replay after invalid configuration, a slow reader, stale callbacks and cancellation', async (t) => {
  const workers = fakeWorker(t)
  const session = await loadLocal({ model })
  const [worker] = workers
  for (const options of [
    null,
    {},
    { prompt: '', maxTokens: 1 },
    { prompt: 'x', cache: 0 },
    { prompt: 'x', maxTokens: 2048 },
    { prompt: 'x', temperature: Infinity },
  ])
    await assert.rejects(session.generate(options).next(), invalid)
  const abort = new AbortController()
  const a = session.generate({ prompt: 'a', signal: abort.signal })
  assert.equal((await a.next()).value, 'fresh')
  await Promise.all(
    Array.from({ length: 10 }, () =>
      assert.rejects(session.generate({ prompt: 'dup' }).next(), {
        code: 'BUSY',
      }),
    ),
  )
  abort.abort()
  await assert.rejects(a.next(), { code: 'CANCELLED' })
  const b = session.generate({ prompt: 'b' })
  const read = b.next()
  worker.emit({ type: 'chunk', id: 1, text: 'stale' })
  worker.emit({ type: 'error', id: 1, code: 'RUNTIME' })
  assert.equal((await read).value, 'fresh')
  worker.emit({ type: 'chunk', id: 2, text: 'next' })
  worker.emit({ type: 'chunk', id: 2, text: '!' })
  worker.emit({ type: 'done', id: 2, metrics: { promptTokens: 2 } })
  assert.equal((await b.next()).value, 'next!')
  assert.equal((await b.next()).done, true)
  assert.equal(session.metrics.promptTokens, 2)
  for await (const text of session.generate({ prompt: 'break' })) {
    assert.equal(text, 'fresh')
    break
  }
  const pending = session.generate({ prompt: 'hang' }).next()
  await Promise.all([session.dispose(), session.dispose()])
  await assert.rejects(pending, { code: 'CLOSED' })
  assert.equal(worker.terminated, 1)
  await assert.rejects(session.generate({ prompt: 'x' }).next(), {
    code: 'CLOSED',
  })
})

test('shard leases released once after partial acquisition, worker loss, timeout or channel failure', async (t) => {
  const workers = fakeWorker(t)
  let leases = 0
  const storage = {
    async open(id) {
      if (id === 'missing') throw Error('missing')
      leases++
      return {
        async blob() {
          return model
        },
        async close() {
          leases--
        },
      }
    },
  }
  await assert.rejects(
    loadLocal({ model: { storage, ids: ['a', 'missing'] } }),
    /missing/,
  )
  assert.equal(leases, 0)
  for (const code of ['TIMEOUT', 'RUNTIME', 'RUNTIME']) {
    const s = await loadLocal({
      model: { storage, ids: ['a', 'b'] },
      timeoutMs: 100,
    })
    assert.equal(leases, 2)
    const worker = workers.at(-1)
    const result = s
      .generate({ prompt: workers.length === 3 ? 'broken' : 'hang' })
      .next()
    if (workers.length === 2) worker.onerror()
    await assert.rejects(result, { code })
    await s.dispose()
    assert.equal(leases, 0)
    assert.equal(worker.terminated, 1)
  }
})
