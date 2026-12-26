/** E2E Qwen stage test against a built site with two independent Chromium processes. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'

const server = process.env.URL
  ? null
  : await preview({ preview: { host: '127.0.0.1', port: 0 } })
const url = new URL(
  'stage/?participants=2',
  process.env.URL ?? server.resolvedUrls.local[0],
).href
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
const invitation = randomBytes(24).toString('hex')
const instances = []
async function open(helper) {
  const b = await chromium.launch()
  instances.push(b)
  const p = await b.newPage({ viewport: { width: 375, height: 720 } })
  p.on('pageerror', console.error)
  await p.goto(url)
  await p.waitForFunction(() =>
    document.querySelector('#preset').textContent.includes('2 browsers'),
  )
  await p.selectOption('#kind', 'qwen')
  await p.setInputFiles('#qwenFile', process.env.MODEL ?? '../models/q4.gguf')
  if (helper) await p.check('#allow')
  await p.fill('#invite', invitation)
  await p.click('summary')
  await p.fill('#relay', 'ws://127.0.0.1:' + relay.address().port)
  await p.check('#host')
  return p
}
try {
  await relay.ready
  const coordinator = await open(false)
  const helper = await open(true)
  await Promise.all([coordinator, helper].map((p) => p.click('#join')))
  await coordinator.waitForFunction(() =>
    document.querySelector('#peers').textContent.endsWith('· 1'),
  )
  assert(await helper.isDisabled('#run'))
  await coordinator.click('#run')
  await coordinator.waitForSelector('#run:enabled', { timeout: 150000 })
  const status = await coordinator.textContent('#status')
  assert.match(status, /Complete/)
  assert.equal(await coordinator.locator('#layers span').count(), 24)
  assert.deepEqual(
    (await coordinator.textContent('#story')).trim().split(' ').map(Number),
    [
      8420, 525, 279, 5109, 504, 220, 16, 311, 220, 16, 15, 1447, 16, 198, 17,
      198,
    ],
  )
  assert(
    await coordinator.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  const download = coordinator.waitForEvent('download')
  await coordinator.click('#export')
  const json = await readFile(await (await download).path(), 'utf8')
  assert(!/tokens"|story"|peer|session|gguf|invitation/.test(json))
  const report = JSON.parse(json)
  assert.equal(report.requests, 34)
  assert.equal(report.remoteCount, 1)
  assert.deepEqual(
    report.owners.map((o) => [o.start, o.end]),
    [
      [0, 12],
      [12, 24],
    ],
  )
  assert(report.computeMs.every((ms) => ms > 0))
  await helper.click('#leave')
  await coordinator.waitForFunction(() =>
    document.querySelector('#peers').textContent.endsWith('· 0'),
  )
  await coordinator.click('#leave')
  console.log(
    JSON.stringify({
      status: 'PASS',
      chromium: instances[0].version(),
      topology: 'Same host · two processes, local relay, host-only ICE',
      report,
    }),
  )
} finally {
  await Promise.all(instances.map((b) => b.close()))
  await relay.close()
  await server?.close()
}
