import { createServer } from 'vite'
import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import assert from 'node:assert/strict'
import { modelDigest } from '../src/distributed/index.ts'

const model = process.env.MODEL ?? '../models/q4.gguf'
const server = await createServer({
  server: { host: '127.0.0.1', port: 5374, hmr: false, watch: null },
  logLevel: 'error',
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
const browsers = [],
  monitors = []
let polling
async function sample() {
  for (const entry of monitors) {
    if (entry.busy) continue
    entry.busy = true
    try {
      const { processInfo } = await entry.cdp.send('SystemInfo.getProcessInfo')
      const kb = processInfo.reduce((sum, p) => {
        try {
          return (
            sum +
            Number(
              readFileSync('/proc/' + p.id + '/smaps_rollup', 'utf8').match(
                /^Pss:\s+(\d+)/m,
              )[1],
            )
          )
        } catch {
          return sum
        }
      }, 0)
      if (kb) entry.samples.push(kb)
    } catch {
    } finally {
      entry.busy = false
    }
  }
}
function snapshot() {
  return monitors.map(({ samples }) => ({
    samples: samples.length,
    peakKiB: Math.max(...samples),
    lastKiB: samples.at(-1),
  }))
}
const evidence = {
  schemaVersion: 1,
  task: 'llm-decoding',
  modelDigest,
  cpu: cpus()[0].model,
  backend: 'WASM SIMD + JS, FP32 KV',
  environment: 'same-host Linux',
  runs: [],
}
async function open() {
  const browser = await chromium.launch()
  browsers.push(browser)
  monitors.push({ cdp: await browser.newBrowserCDPSession(), samples: [] })
  evidence.browser = browser.version()
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  await page.goto(server.resolvedUrls.local[0] + 'tests/qwen.html')
  await page.waitForFunction(() => window.api)
  await page.setInputFiles('input', model)
  await page.evaluate(() => {
    window.reads = 0
    window.owner = {
      context: 128,
      budgetBytes: 512 * 2 ** 20,
      source: {
        async read(offset, n) {
          window.reads += n
          return new Uint8Array(
            await document
              .querySelector('input')
              .files[0].slice(offset, offset + n)
              .arrayBuffer(),
          )
        },
      },
    }
  })
  return page
}
try {
  await server.listen()
  await relay.ready
  const host = await open()
  const opts = {
    session: await host.evaluate(() => api.newSessionId()),
    prompt: [
      151644, 872, 198, 2507, 504, 220, 16, 311, 220, 16, 15, 304, 6364, 13,
      151645, 198, 151644, 77091, 198,
    ],
    maxTokens: 16,
    stepTimeoutMs: 2500,
  }
  const run = async (targets = [], generation = 1, replay = []) =>
    host.evaluate(
      async (o) => {
        window.reads = 0
        window.committed = [...o.replay]
        window.control = new AbortController()
        const states = []
        const result = await api.generateStages({
          onState: (state) => states.push(state),
          ...owner,
          ...o,
          transport: window.port,
          signal: control.signal,
          onToken(id) {
            committed.push(id)
          },
        })
        if (states.join(',') !== 'validated,allocated,running,released')
          throw Error('Missing execution state')
        return result
      },
      { ...opts, targets, generation, replay },
    )
  polling = setInterval(sample, 500)
  const local = await run()
  local.pss = snapshot()
  assert.deepEqual(
    local.tokens,
    [
      8420, 525, 279, 5109, 504, 220, 16, 311, 220, 16, 15, 1447, 16, 198, 17,
      198,
    ],
  )
  console.error(local)
  evidence.runs.push(local)
  assert.equal(
    await host.evaluate(() => reads),
    local.metrics.owners[0].weightBytes,
  )
  if (!process.env.SOLO) {
    const bulk = process.env.BULK === '1'
    const pages = [host, await open()]
    if (!bulk) pages.push(await open())
    const room = {
      roomId: 'qwen' + randomBytes(16).toString('hex'),
      secret: randomBytes(24).toString('hex'),
      signallingUrls: ['ws://127.0.0.1:' + relay.address().port],
    }
    const [coordinator, ...ids] = await Promise.all(
      pages.map((page) => page.evaluate((o) => connect(o), room)),
    )
    await Promise.all(
      pages.map((page) =>
        page.waitForFunction(
          (count) =>
            room.peers.filter((p) => p.state === 'connected').length === count,
          pages.length - 1,
        ),
      ),
    )
    for (const size of [2, 3]) {
      const targets = ids.slice(0, size - 1).map((peer, i) => ({
        peer,
        start: ((i + 1) * 24) / size,
        end: ((i + 2) * 24) / size,
      }))
      if (size === 3) {
        await host.evaluate((target) => {
          const source = document.querySelector('input').files[0]
          window.transferred = 0
          window.unshare = api.shareStageWeights(room, target.peer, target, {
            async read(offset, n) {
              window.transferred += n
              return new Uint8Array(
                await source.slice(offset, offset + n).arrayBuffer(),
              )
            },
          })
        }, targets[1])
      }
      for (const [i, target] of targets.entries())
        await pages[i + 1].evaluate(
          (o) => {
            window.stopStage?.()
            window.reads = 0
            if (o.start === 16) {
              document.querySelector('input').value = ''
              const remote = api.remoteStageWeights(room, o.coordinator)
              window.owner.source = {
                async read(offset, n, opt) {
                  window.reads += n
                  return remote.read(offset, n, opt)
                },
              }
            }
            window.stopStage = api.serveStage({
              ...owner,
              ...o,
              transport: port,
            })
          },
          { ...target, coordinator, session: opts.session },
        )
      const reset = () => monitors.forEach((m) => (m.samples = []))
      if (bulk) {
        const { compareBulk } = await import('./qwen-bulk.mjs')
        evidence.bulk = await compareBulk({
          host,
          helper: pages[1],
          opts,
          targets,
          reference: local.tokens,
          reset,
          snapshot,
        })
        break
      }
      reset()
      const result = await run(targets, size)
      result.pss = snapshot().slice(0, size)
      console.error(result)
      assert.deepEqual(result.tokens, local.tokens)
      assert.equal(result.metrics.requests, 34 * (size - 1))
      assert.ok(result.metrics.computeMs.every((ms) => ms > 0))
      for (let i = 0; i < size; i++)
        assert.equal(
          await pages[i].evaluate(() => reads),
          result.metrics.owners[i].weightBytes,
        )
      evidence.runs.push(result)
      if (size === 3) {
        result.weightTransferBytes = await host.evaluate(() => transferred)
        assert.equal(
          result.weightTransferBytes,
          result.metrics.owners[2].weightBytes,
        )
        await host.evaluate(() => (window.committed = []))
        const pending = run(targets, 4).then(
          () => null,
          (e) => String(e),
        )
        await host.waitForFunction(
          () => window.committed?.length >= 2,
          {},
          { timeout: 90000 },
        )
        const start = performance.now()
        await browsers[2].close()
        const failure = await pending
        assert.ok(failure)
        const detectionMs = performance.now() - start
        const replay = await host.evaluate(() => committed)
        assert.ok(replay.length >= 2 && replay.length < 16)
        const recovered = await run([], 5, replay)
        assert.deepEqual(await host.evaluate(() => committed), local.tokens)
        evidence.recovery = {
          detectionMs,
          replayed: replay.length,
          ...recovered,
        }
        await host.evaluate(() => (window.committed = []))
        const cancelled = run(
          targets.slice(0, 1).map((t) => ({ ...t, end: 24 })),
          6,
        ).then(
          () => null,
          (e) => String(e),
        )
        // Replace the helper with a wider range in a new lease.
        assert.ok(await cancelled)
        await pages[1].evaluate(
          (o) => {
            window.stopStage()
            window.stopStage = api.serveStage({
              ...owner,
              ...o,
              transport: port,
            })
          },
          { start: 12, end: 24, coordinator, session: opts.session },
        )
        const aborting = run([{ peer: ids[0], start: 12, end: 24 }], 7).then(
          () => null,
          (e) => String(e),
        )
        await host.waitForFunction(() => committed.length >= 1, undefined, {
          timeout: 90000,
        })
        const cancelTime = performance.now()
        await host.evaluate(() => control.abort())
        assert.match(await aborting, /abort/i)
        evidence.cancelMs = performance.now() - cancelTime
      }
    }
  }
  console.log(JSON.stringify(evidence, null, 2))
} finally {
  clearInterval(polling)
  for (const b of browsers) await b.close()
  await relay.close()
  await server.close()
}
