import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { strict as assert } from 'node:assert'
import { randomBytes } from 'node:crypto'
import { cpus } from 'node:os'
const server = await createServer({
  server: { host: '127.0.0.1', port: 5191 },
  logLevel: 'error',
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
await server.listen()
await relay.ready
const config = [
  randomBytes(24).toString('hex'),
  'ws://127.0.0.1:' + relay.address().port,
]
const browsers = []
const evidence = { cpu: cpus()[0].model, runs: [] }
function summary(xs) {
  const sorted = xs.toSorted((a, b) => a - b)
  return [
    xs.length,
    ...[0.5, 0.95].map((q) => sorted[Math.ceil(q * xs.length) - 1]),
  ]
}
async function open() {
  const b = await chromium.launch()
  browsers.push(b)
  evidence.version = b.version()
  const p = await b.newPage()
  await p.goto(server.resolvedUrls.local[0] + 'stage/')
  await p.evaluate(async (params) => {
    const mod = await import('/stage/interference.ts')
    window.trial = await mod.connect(...params)
  }, config)
  return p
}
try {
  const [p] = await Promise.all([open(), open()])
  const modes = ['idle', 'control', 'split', 'shared', 'paced']
  const repetitions = Number(process.env.REPEAT ?? 3)
  assert.ok(
    Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 100,
  )
  for (let i = 0; i < repetitions; i++) {
    for (const mode of i % 2 ? [...modes].reverse() : modes) {
      const { tokens, ...r } = await p.evaluate(
        (name) => window.trial(name),
        mode,
      )
      if (tokens) {
        evidence.tokens ??= tokens
        assert.deepEqual(tokens, evidence.tokens)
        assert.equal(r.activationBytes, 192 * 552)
      }
      r.control = summary(r.controlMs)
      r.step = summary(r.intervals)
      if (r.fileMs) {
        assert.ok(r.lastAcked > r.firstAcked)
        r.mbps = (8 * r.acked) / 1000 / r.fileMs
      }
      console.error(mode, r.control, r.step, r.fileMs)
      evidence.runs.push(r)
    }
  }
  evidence.status = 'PASS'
} catch (e) {
  evidence.status = 'FAIL'
  evidence.error = String(e)
  process.exitCode = 1
} finally {
  await Promise.all(browsers.map((b) => b.close()))
  await relay.close()
  await server.close()
  console.log(JSON.stringify(evidence))
}
