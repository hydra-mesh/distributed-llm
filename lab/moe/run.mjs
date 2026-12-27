import { createServer } from 'vite'
import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import assert from 'node:assert/strict'
import { verify } from './verify.mjs'
import weights from './weights.json' with { type: 'json' }

const file = await verify()
const layout = JSON.parse(execFileSync('python3', ['lab/moe/layout.py', file]))
const fixtures = readFileSync(
  process.env.REFERENCE ?? 'lab/moe/results/reference.jsonl',
  'utf8',
)
  .trim()
  .split('\n')
  .map(JSON.parse)
const cache = Number(process.env.CACHE_MIB ?? 1024) * 2 ** 20
assert.ok(Number.isSafeInteger(cache) && cache >= 0 && cache <= 2048 * 2 ** 20)
const server = await createServer({
  server: { host: '127.0.0.1', port: 5374, hmr: false, watch: null },
  logLevel: 'error',
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
const random = () => randomBytes(20).toString('hex')
async function run(mode, fixture) {
  assert.ok(['local', 'layers', 'experts'].includes(mode))
  assert.equal(fixture.sha256, weights.sha256)
  const browsers = [],
    pages = [],
    peakPssKiB = [],
    timers = []
  const room = {
    roomId: 'moe' + random(),
    secret: random(),
    signallingUrls: ['ws://127.0.0.1:' + relay.address().port],
  }
  try {
    for (let rank = 0; rank < (mode === 'local' ? 1 : 2); rank++) {
      const b = await chromium.launch()
      browsers.push(b)
      const cdp = await b.newBrowserCDPSession()
      let busy = false
      timers.push(
        setInterval(async () => {
          if (busy) return
          busy = true
          try {
            const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
            let pss = 0
            for (const { id } of processInfo) {
              try {
                pss += Number(
                  readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(
                    /^Pss:\s+(\d+)/m,
                  )[1],
                )
              } catch {}
            }
            if (pss) peakPssKiB[rank] = Math.max(peakPssKiB[rank] ?? 0, pss)
          } catch {
          } finally {
            busy = false
          }
        }, 500),
      )
      const p = await b.newPage()
      pages.push(p)
      p.on('pageerror', console.error)
      await p.goto(server.resolvedUrls.local[0] + 'lab/moe/index.html')
      await p.waitForFunction(() => window.start)
      await p.setInputFiles('input', file)
    }
    const ids = await Promise.all(
      pages.map((p, rank) =>
        p.evaluate((o) => start(o), {
          rank,
          mode,
          layout,
          room,
          cache: cache / pages.length,
        }),
      ),
    )
    if (pages.length === 2)
      await Promise.all(
        pages.map(async (p, i) => {
          await p.evaluate((id) => link(id), ids[1 - i])
          await p.waitForFunction(() =>
            connection.peers.some((p) => p.state === 'connected'),
          )
        }),
      )
    const result = await pages[0].evaluate(
      async (o) => ({ ...(await call(o)), ...window.stats }),
      { op: 'generate', input: fixture.input, count: fixture.output.length },
    )
    const owners = await Promise.all(
      pages.map((p) => p.evaluate(() => call({ op: 'stats' }))),
    )
    const steps = fixture.input.length + result.tokens.length - 1
    const total = (key) => owners.reduce((s, o) => s + o[key], 0)
    assert.equal(total('layerCalls'), 40 * steps)
    assert.equal(total('sharedCalls'), 40 * steps)
    assert.equal(total('expertCalls'), 320 * steps)
    assert.equal(total('expertBytes') + total('hitBytes'), 611516416 * steps)
    assert.ok(total('peakCacheBytes') <= cache)
    assert.equal(total('allowedBytes'), weights.bytes - layout.output.offset)
    if (mode === 'layers') assert.equal(result.requests, steps)
    if (mode === 'experts')
      assert.equal(owners[1].expertCalls, result.remoteCount)
    if (mode !== 'local')
      assert.ok(result.requests > 0 && owners.every((o) => o.expertCalls > 0))
    const matched = fixture.output.join() === result.tokens.join()
    console.log(
      JSON.stringify({
        mode,
        id: fixture.id,
        task: fixture.task,
        sha256: weights.sha256,
        chromium: browsers[0].version(),
        cpu: cpus()[0].model,
        cache,
        steps,
        matched,
        ...result,
        owners,
        peakPssKiB,
      }),
    )
    if (!matched) process.exitCode = 1
    return result.tokens
  } finally {
    timers.forEach(clearInterval)
    await Promise.all(browsers.map((b) => b.close()))
  }
}
try {
  await server.listen()
  await relay.ready
  const fixture = fixtures.find(
    (f) =>
      f.id === (process.env.CASE ?? 'mini') &&
      (!process.env.TASK || f.task === process.env.TASK),
  )
  assert.ok(fixture)
  let baseline
  for (const mode of (process.env.MODES ?? 'local,layers,experts').split(',')) {
    const tokens = await run(mode, fixture)
    baseline ??= tokens
    assert.deepEqual(tokens, baseline)
  }
} finally {
  await relay.close()
  await server.close()
}
