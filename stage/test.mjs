import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { chromium, firefox, webkit } from 'playwright'
import { randomBytes } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { cpus, platform, release } from 'node:os'
const url = process.argv[2] ?? 'http://localhost:5183/stage/'
const engine = process.env.ENGINE ?? 'chromium'
const repeat = Number(process.env.REPEAT ?? 3)
assert.ok(Number.isInteger(repeat) && repeat >= 1)
const expected = `Once upon a time, there was a little girl named Lily. She loved to play outside in the park. One day, she saw a big, red ball. She wanted to play with it, but it was too high.
Lily`
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
await relay.ready
const invitation = randomBytes(24).toString('hex')
const instances = [],
  pages = []
const results = {
  engine,
  host: [platform(), release(), cpus()[0].model],
  runs: [],
  topology:
    'same-host, separate browser launches, localhost WS relay, host-only ICE',
}
async function open() {
  const loopback = engine === 'firefox' && !!process.env.LOOPBACK
  if (loopback) results.loopback = true
  const numeric = process.env.NUMERIC_ICE === '1'
  results.numericIce = numeric
  const b = await { chromium, firefox, webkit }[engine].launch({
    ...(engine === 'chromium' && numeric
      ? { args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] }
      : {}),
    ...(engine === 'firefox'
      ? {
          firefoxUserPrefs: {
            ...(loopback ? { 'media.peerconnection.ice.loopback': true } : {}),
            ...(numeric
              ? { 'media.peerconnection.ice.obfuscate_host_addresses': false }
              : {}),
          },
        }
      : {}),
  })
  instances.push(b)
  results.version = b.version()
  const p = await b.newPage({ viewport: { width: 360, height: 720 } })
  p.on('pageerror', (e) => console.error(e.message))
  pages.push(p)
  await p.goto(url)
  await p.waitForLoadState('networkidle')
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  )
  return p
}
async function join(p) {
  await p.fill('#invite', invitation)
  await p.click('summary')
  await p.fill('#relay', 'ws://127.0.0.1:' + relay.address().port)
  await p.check('#host')
  await p.click('#join')
  await p.waitForFunction(
    () => !document.querySelector('#leave').disabled,
    null,
    { timeout: 10000 },
  )
}

async function run(mode, kill = false) {
  const p = pages[0]
  await p.selectOption('#mode', mode)
  await p.click('#run')
  if (kill) {
    await p.waitForFunction(
      () => document.querySelector('#story').textContent.length > 12,
      null,
      { polling: 5, timeout: 5000 },
    )
    await instances[1].close()
  }
  await p.waitForFunction(
    () => !document.querySelector('#run').disabled,
    null,
    { timeout: 30000 },
  )
  const raw = await p.textContent('#result')
  assert.ok(raw, await p.textContent('#status'))
  const { tokens, story, ...metrics } = JSON.parse(raw)
  assert.equal(story, expected)
  const n = mode === 'room' ? pages.length : Number(mode)
  assert.equal(tokens.length, 64)
  if (!results.tokens) Object.assign(results, { tokens, story })
  assert.deepEqual(tokens, results.tokens)
  const { ownership } = metrics.trials[0]
  assert.equal(ownership.length, n)
  assert.deepEqual(
    ownership.flat().map((layer) => layer.id),
    [0, 1, 2, 3, 4],
  )
  assert.ok(
    ownership.every((group) =>
      group.every((x) => x.weightBytes === 181760 && x.kvBytes === 131072),
    ),
  )
  const last = metrics.trials.at(-1)
  assert.ok(last.stats.every((s) => s.position === 64 && s.computeMs > 0))
  if (kill) {
    assert.ok(metrics.recovery?.committed > 0 && metrics.recovery.nextMs > 0)
    assert.equal(last.ownership.length, 1)
  } else {
    assert.equal(metrics.recovery, null)
    assert.equal(metrics.requests, mode === 'room' ? 64 * (n - 1) : 0)
    assert.equal(metrics.bytes, metrics.requests * 552)
  }
  results.runs.push({ mode, n, kill, ...metrics })
  console.error(
    mode,
    n,
    kill,
    metrics.tokensPerSecond.toFixed(1),
    metrics.bytes,
  )
}
try {
  const p = await open()
  await p.fill('#budget', '800')
  await p.click('#run')
  await p.waitForFunction(
    () =>
      document.querySelector('#status').textContent.includes('budget exceeded'),
    null,
    { timeout: 3000 },
  )
  results.localBudgetRejectedKiB = 800
  await p.fill('#budget', '2048')
  for (const mode of ['1', '2'])
    for (let i = 0; i < repeat; i++) await run(mode)
  if (!process.env.LOCAL) {
    await Promise.all([join(p), join(await open())])
    for (const n of [2, 3]) {
      if (n === 3) {
        await join(await open())
        for (const participant of pages)
          await participant.fill('#budget', '800')
      }
      await p.waitForFunction(
        (n) =>
          document.querySelector('#peers').textContent.endsWith('· ' + (n - 1)),
        n,
        { timeout: 20000 },
      )
      for (let i = 0; i < repeat; i++) await run('room')
    }
    for (const participant of pages) await participant.fill('#budget', '2048')
    await p.fill('#count', '512')
    await p.click('#run')
    await p.waitForFunction(
      () => document.querySelector('#story').textContent.length > 12,
      null,
      { polling: 10, timeout: 5000 },
    )
    await p.click('#stop')
    await p.waitForFunction(
      () => document.querySelector('#status').textContent === 'Cancelled',
      null,
      { timeout: 5000 },
    )
    results.cancel = 'PASS'
    await p.fill('#count', '64')
    await run('room', true)
  }
  results.status = 'PASS'
} catch (e) {
  results.status = 'FAIL'
  results.error = String(e)
  process.exitCode = 1
} finally {
  await Promise.all(instances.map((b) => b.close()))
  await relay.close()
  console.log(JSON.stringify(results))
}
