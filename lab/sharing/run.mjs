import { chromium } from 'playwright'
import { createServer } from 'vite'
import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { createHash, randomBytes } from 'node:crypto'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import models from '../catalog/models.json' with { type: 'json' }
import { planSession, deviceAssignment } from '../../src/advisor/session.ts'
import manifest from '../moe/parts-q4.json' with { type: 'json' }
import weights from '../moe/weights.json' with { type: 'json' }

// Fixed Qwen3.6 UD-Q4_K_M tensor blk.35.ffn_down_exps, expert 42.
// This fixture treats one projection as an isolated synthetic part.
const full = process.env.FULL_PART === '1'
assert.equal(weights.sha256, manifest.sha256)
const [part] = manifest.parts.filter((p) => p.part === 1)
assert.equal(manifest.parts.filter((p) => p.part === 1).length, 1)
const range = full
  ? {
      part: 1,
      offset: part.offset,
      bytes: part.length,
      digest: manifest.sha256ByPart[1],
      model: weights.sha256,
      chunk: 126976,
    }
  : {
      part: 0,
      chunk: 49152,
      offset: 19465325280 + 42 * 720896,
      bytes: 720896,
      digest:
        'f6961bd0ebe9b5c9020b32f227d9c51748f83787928d21ed49e5245f3b51deed',
    }
const path = resolve(process.env.MODEL ?? '../models/moe.gguf')
const file = await open(path, 'r')
const reference = full ? null : Buffer.alloc(range.bytes)
try {
  assert.equal((await file.stat()).size, weights.bytes)
  if (full) {
    const hash = createHash('sha256')
    const stream = file.createReadStream({
      start: range.offset,
      end: range.offset + range.bytes - 1,
      autoClose: false,
    })
    for await (const data of stream) hash.update(data)
    assert.equal(hash.digest('hex'), range.digest)
  } else {
    const { bytesRead } = await file.read(
      reference,
      0,
      range.bytes,
      range.offset,
    )
    assert.equal(bytesRead, range.bytes)
    assert.equal(
      createHash('sha256').update(reference).digest('hex'),
      range.digest,
    )
  }
} finally {
  await file.close()
}

const browsers = [],
  pages = []
const server = await createServer({
  server: { host: '127.0.0.1', port: 5376, hmr: false, watch: null },
  logLevel: 'error',
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
try {
  await server.listen()
  await relay.ready
  const room = {
    secret: randomBytes(20).toString('hex'),
    roomId: randomBytes(20).toString('hex'),
    signallingUrls: ['ws://127.0.0.1:' + relay.address().port],
    iceServers: [],
    waitForPeerMs: 15000,
  }
  for (let i = 0; i < 2; i++) {
    const browser = await chromium.launch()
    browsers.push(browser)
    const page = await browser.newPage()
    pages.push(page)
    page.on('pageerror', console.error)
    await page.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1'
        ? route.continue()
        : route.abort(),
    )
    await page.goto(server.resolvedUrls.local[0] + 'lab/sharing/')
    await page.waitForFunction(() => window.join)
  }
  const [sender, receiver] = pages
  await sender.setInputFiles('input', path)
  const [a, b] = await Promise.all(
    pages.map((page) => page.evaluate((config) => window.join(config), room)),
  )
  await Promise.all(
    pages.map((page) =>
      page.waitForFunction(() =>
        window.room.peers.some((p) => p.state === 'connected'),
      ),
    ),
  )
  await sender.evaluate((config) => window.serve(config), {
    recipient: b,
    range,
  })
  let setup
  if (full) {
    const sha256 = manifest.sha256
    const model = models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')
    const grant = { id: b, freeBytes: range.bytes, ramBytes: 30e9, manifest }
    const {
      options: [plan],
    } = planSession({
      models: [model],
      contextTokens: 131072,
      laptops: [
        {
          id: a,
          ramBytes: 0,
          freeBytes: 0,
          storageOnly: true,
          msPerLayer: 1,
          boundaryMs: 1,
          inventory: [{ sha256, parts: [1] }],
        },
        {
          id: b,
          freeBytes: grant.freeBytes,
          ramBytes: grant.ramBytes,
          msPerLayer: 1,
          boundaryMs: 1,
          inventory: [
            {
              sha256,
              parts: manifest.parts.map((p) => p.part).filter((p) => p !== 1),
            },
          ],
        },
      ],
    })
    assert.equal(plan.internetBytes, 0)
    const assignment = deviceAssignment(plan, b)
    assert.deepEqual(assignment.required, [
      { sha256, part: 1, bytes: range.bytes, to: b, from: a },
    ])
    setup = { assignment, grant }
  }
  const result = await receiver.evaluate((config) => window.receive(config), {
    from: a,
    to: b,
    range,
    setup,
  })
  const { encoded, ...stats } = result
  if (!full) assert.deepEqual(Buffer.from(encoded, 'base64'), reference)
  assert.equal(stats.readback, range.digest)
  assert.equal(stats.commits, 1)
  assert.equal(stats.aborts, full ? 0 : 1)
  const source = await sender.evaluate(() => window.sent)
  assert.equal(source.bytes, (full ? 1 : 2) * range.bytes)
  assert.equal(
    source.requests,
    Math.ceil(range.bytes / range.chunk) * (full ? 1 : 2),
  )
  console.log(
    JSON.stringify({
      chromium: browsers[0].version(),
      range,
      source,
      planner: full ? 'planSession+deviceAssignment+prepareDevice' : undefined,
      ...stats,
      byteMatch: full ? undefined : true,
    }),
  )
} finally {
  await Promise.all(browsers.map((b) => b.close()))
  await relay.close()
  await server.close()
}
