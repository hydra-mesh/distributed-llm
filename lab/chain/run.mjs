// Production Vite build of a public-package consumer. No private inference imports.
import { build, preview } from 'vite'
import { chromium } from 'playwright'
import { createWsRelayServer } from '@trystero-p2p/ws-relay/server'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { newSessionId } from '@hydra-mesh/distributed-llm/distributed'
import {
  planSession,
  deviceAssignment,
} from '@hydra-mesh/distributed-llm/advisor'
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import manifest from '@hydra-mesh/distributed-llm/parts-q4.json' with { type: 'json' }
import { direct } from '../dutch/cases.mjs'
import { verify } from '../moe/verify.mjs'

const root = resolve('lab/chain')
const config = {
  root,
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  build: { target: 'es2023', assetsInlineLimit: 0 },
}
await build(config)
const rows = (name) =>
  readFileSync('lab/moe/results/' + name + '.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
const fixtures = [
  {
    ...rows('reference').find((r) => r.id === 'correction'),
    prompt:
      'Noor krijgt de sleutel. Correctie: Daan krijgt hem. Wie krijgt de sleutel? Antwoord met één naam.',
  },
  {
    ...rows('direct').find((r) => r.id === 'wiki'),
    prompt: direct().find((r) => r.id === 'wiki').prompt,
  },
]
console.error('Verifying source GGUF')
const file = await verify()
const server = await preview({
  ...config,
  preview: { host: '127.0.0.1', port: 5377, strictPort: true },
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
const random = () => randomBytes(20).toString('hex')
await using directory = await mkdtempDisposable(resolve(tmpdir(), 'hydra-q36-'))
const browsers = []
try {
  await relay.ready
  for (const f of fixtures) {
    const pages = []
    const room = {
      secret: random(),
      roomId: 'chain' + random(),
      signallingUrls: ['ws://127.0.0.1:' + relay.address().port],
      iceServers: [],
      waitForPeerMs: 30000,
    }
    for (let i = 0; i < 2; i++) {
      const b = await chromium.launchPersistentContext(
        resolve(directory.path, 'peer' + i),
      )
      browsers.push(b)
      const p = await b.newPage()
      pages.push(p)
      p.on('pageerror', console.error)
      p.on('console', (msg) => {
        if (msg.type() === 'error') console.error(msg.text())
      })
      await p.route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1'
          ? route.continue()
          : route.abort(),
      )
      await p.goto(server.resolvedUrls.local[0])
      await p.waitForFunction(() => window.join)
    }
    const [a, b] = pages
    await a.setInputFiles('input', file)
    const ids = await Promise.all(
      pages.map((p) => p.evaluate((c) => window.join(c), room)),
    )
    await Promise.all(
      pages.map((p) =>
        p.waitForFunction(() =>
          window.room.peers.some((p) => p.state === 'connected'),
        ),
      ),
    )
    const sha256 = manifest.sha256
    const family = ['UD-Q5_K_M', 'UD-Q4_K_M', 'UD-Q3_K_M'].map((q) =>
      models.find((m) => m.id === 'Qwen3.6-35B-A3B-' + q),
    )
    const laptops = ids.map((id, i) => ({
      id,
      ramBytes: i ? 2e9 : 21.2e9,
      freeBytes: i ? 2e9 : 0,
      inventory: i ? [] : [{ sha256, parts: 'all' }],
      msPerLayer: i + 1,
      boundaryMs: 3,
    }))
    const stored = await b.evaluate(async (hashes) => {
      const root = await navigator.storage.getDirectory()
      const ids = []
      for await (const name of root.keys()) ids.push(hashes.indexOf(name))
      return ids.sort((a, b) => a - b)
    }, manifest.sha256ByPart)
    assert.deepEqual(stored, f.id === 'correction' ? [] : [39, 40])
    const existingBytes = stored.reduce(
      (n, id) => n + manifest.parts[id].length,
      0,
    )
    laptops[1].inventory.push({ sha256, parts: stored })
    laptops[1].freeBytes -= existingBytes
    let transfer = null
    const start = performance.now()
    const {
      options: [plan],
      rejected,
    } = planSession({ models: family, laptops, contextTokens: 512 })
    assert.equal(plan.sha256, sha256)
    assert.equal(f.sha256, sha256)
    assert.equal(plan.internetBytes, 0)
    assert.equal(rejected.length, 2)
    assert.deepEqual(
      plan.owners.map((o) => o.end),
      [38, 40],
    )
    const assignments = ids.map((id) => deviceAssignment(plan, id))
    const parts = assignments[1].owner.parts
    if (!stored.length) {
      assert.deepEqual(
        plan.required.map((t) => t.part),
        [39, 40],
      )
      console.error('Cold transfer', plan.peerBytes)
      await a.evaluate((args) => window.share(args), { peer: ids[1], parts })
      transfer = await b.evaluate((args) => window.prepare(args), {
        assignment: assignments[1],
        grant: laptops[1],
      })
      const sent = await a.evaluate(() => window.unshare())
      assert.equal(transfer.bytes, plan.peerBytes)
      assert.equal(sent.bytes, transfer.bytes)
      assert.equal(sent.requests, transfer.requests)

      console.error('Verified and published', transfer)
    } else {
      assert.equal(plan.required.length, 0)
      assert.equal(plan.peerBytes, 0)
    }
    const session = newSessionId()
    const opened = await Promise.all(
      pages.map((p, i) =>
        p.evaluate((args) => window.activate(args), {
          assignment: assignments[i],
          peer: ids[1 - i],
          session,
        }),
      ),
    )
    assert.equal(opened[1].bytes, existingBytes + plan.peerBytes)
    assert.equal(opened[0].bytes + opened[1].bytes, family[1].bytes)
    assert.deepEqual(
      opened.flatMap((o) => o.parts),
      Array.from({ length: 41 }, (_, i) => i),
    )
    console.error('Generating', f.id)
    const output = await a.evaluate((args) => window.generate(args), {
      prompt: f.prompt,
      maxTokens: 32,
    })
    const stats = await Promise.all(
      pages.map((p) => p.evaluate(() => window.finish())),
    )
    assert.equal(output.finishReason, 'stop')
    assert.deepEqual(output.input, f.input)
    assert.deepEqual(output.tokens, f.output)
    assert.equal(output.text, f.synthetic)
    const steps = f.input.length + f.output.length
    for (const [i, s] of stats.entries()) {
      assert.equal(s.layerCalls, steps * (i ? 2 : 38))
      assert.equal(s.expertCalls, s.layerCalls * 8)
      assert.equal(s.requests, steps)
      assert.equal(s.shard.bytes, opened[i].bytes)
    }
    console.log(
      JSON.stringify({
        id: f.id,
        sha256,
        chromium: browsers[0].browser().version(),
        stored,
        contextTokens: plan.contextTokens,
        internetBytes: plan.internetBytes,
        transfer: plan.peerBytes ? transfer : null,
        opened,
        steps,
        stats,
        ...output,
        totalMs: performance.now() - start,
      }),
    )
    await Promise.all(browsers.splice(0).map((b) => b.close()))
  }
} finally {
  await Promise.all(browsers.map((b) => b.close()))
  await relay.close()
  await server.close()
}
