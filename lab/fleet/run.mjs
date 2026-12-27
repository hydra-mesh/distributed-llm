// Reuse the public API application, including real WebRTC and verified OPFS staging.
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
  planQwen36Session,
  deviceAssignment,
} from '@hydra-mesh/distributed-llm/advisor'
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import manifest from '@hydra-mesh/distributed-llm/parts-q4.json' with { type: 'json' }
import { verify } from '../moe/verify.mjs'

const config = {
  root: resolve('lab/chain'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  build: { target: 'es2023', assetsInlineLimit: 0 },
}
const reference = readFileSync('lab/moe/results/reference.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map(JSON.parse)
  .find((r) => r.id === 'correction')
const query = {
  prompt:
    'Noor krijgt de sleutel. Correctie: Daan krijgt hem. Wie krijgt de sleutel? Antwoord met één naam.',
  maxTokens: 32,
  stream: true,
}
const steps = reference.input.length + reference.output.length
const sha256 = manifest.sha256
assert.equal(reference.sha256, sha256)
const family = ['UD-Q5_K_M', 'UD-Q4_K_M', 'UD-Q3_K_M'].map((q) =>
  models.find((m) => m.id === 'Qwen3.6-35B-A3B-' + q),
)
const disk = process.env.FLEET_DISK === '1'
const contextTokens = disk ? 131072 : 512
function choose(laptops) {
  if (disk) {
    const {
      options: [plan],
    } = planQwen36Session({ laptops, contextTokens })
    assert.equal(plan.sha256, sha256)
    assert.equal(plan.internetBytes, 0)
    return plan
  }
  const { options, rejected } = planSession({
    models: family,
    laptops,
    contextTokens,
  })
  assert.equal(options.length, 1)
  assert.deepEqual(
    rejected.map((r) => r.reason),
    ['internet', 'internet'],
  )
  const [plan] = options
  assert.equal(plan.sha256, sha256)
  assert.equal(plan.internetBytes, 0)
  return plan
}

await build(config)
console.error('Verifying source GGUF')
const file = await verify()
await using directory = await mkdtempDisposable(
  resolve(tmpdir(), 'hydra-fleet-'),
)
const server = await preview({
  ...config,
  preview: { host: '127.0.0.1', port: disk ? 5379 : 5378, strictPort: true },
})
const relay = createWsRelayServer({ host: '127.0.0.1', port: 0 })
const random = () => randomBytes(20).toString('hex')
const browsers = []
const pages = []
try {
  await relay.ready
  const room = {
    secret: random(),
    roomId: 'fleet' + random(),
    signallingUrls: ['ws://127.0.0.1:' + relay.address().port],
    iceServers: [],
    waitForPeerMs: 30000,
  }
  for (let i = 0; i < 3; i++) {
    const browser = await chromium.launchPersistentContext(
      resolve(directory.path, 'peer' + i),
    )
    browsers.push(browser)
    const p = await browser.newPage()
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
  await a.waitForFunction(
    (ids) =>
      ids.every((id) =>
        window.room.peers.some(
          (p) => p.peerId === id && p.state === 'connected',
        ),
      ),
    ids.slice(1),
  )
  const laptops = ids.map((id, i) => ({
    id,
    ramBytes: disk ? [7.8e9, 500e6, 750e6][i] : i ? 700e6 : 21.2e9,
    cacheBytes: (disk && i === 2 ? 128 : 384) * 2 ** 20,
    freeBytes: i ? 700e6 : 0,
    inventory: i ? [] : [{ sha256, parts: 'all' }],
    msPerLayer: i + 1,
    boundaryMs: 3,
  }))
  if (disk) {
    const original = laptops.map((d) => ({ ...d, cacheBytes: 384 * 2 ** 20 }))
    assert.equal(
      planQwen36Session({ laptops: original, contextTokens }).rejected[0]
        .reason,
      'capacity',
    )
  }
  const plan = choose(laptops)
  assert.deepEqual(
    plan.owners.map((o) => o.end),
    [38, 39, 40],
  )
  assert.deepEqual(
    plan.required.map((t) => t.part),
    [39, 40],
  )
  const transfers = []
  for (const [i, t] of plan.required.entries()) {
    const rank = i + 1
    assert.equal(t.from, ids[0])
    assert.equal(t.to, ids[rank])
    const assignment = deviceAssignment(plan, t.to)
    console.error('Cold transfer', t.part, t.bytes)
    await a.evaluate((args) => window.share(args), {
      peer: t.to,
      parts: assignment.owner.parts,
    })
    const transfer = await pages[rank].evaluate(
      (args) => window.prepare(args),
      { assignment, grant: laptops[rank] },
    )
    const sent = await a.evaluate(() => window.unshare())
    assert.equal(transfer.bytes, t.bytes)
    assert.equal(sent.bytes, transfer.bytes)
    assert.equal(sent.requests, transfer.requests)
    transfers.push({ part: t.part, ...transfer })
  }
  assert.equal(
    transfers.reduce((sum, t) => sum + t.bytes, 0),
    plan.peerBytes,
  )

  async function activate(plan) {
    const session = newSessionId()
    const targets = plan.owners
      .slice(1)
      .map(({ id: peer, start, end }) => ({ peer, start, end }))
    const opened = await Promise.all(
      plan.owners.map(({ id }, i) =>
        pages[i].evaluate((args) => window.activate(args), {
          assignment: deviceAssignment(plan, id),
          session,
          ...(i ? { peer: ids[0] } : targets.length ? { targets } : {}),
        }),
      ),
    )
    assert.equal(
      opened.reduce((sum, o) => sum + o.bytes, 0),
      family[1].bytes,
    )
    assert.deepEqual(
      opened.flatMap((o) => o.parts),
      Array.from({ length: 41 }, (_, i) => i),
    )
    return opened
  }

  async function run(phase, plan, opened, pass, transfers) {
    console.error('Generating', phase)
    const output = await a.evaluate((args) => window.generate(args), query)
    assert.equal(output.finishReason, 'stop')
    assert.deepEqual(output.input, reference.input)
    assert.deepEqual(output.tokens, reference.output)
    assert.deepEqual(output.streamed, reference.output)
    assert.equal(output.text, reference.synthetic)
    const stats = await Promise.all(
      plan.owners.map((_, i) => pages[i].evaluate(() => window.stats())),
    )
    const replies = await a.evaluate(() => window.replies)
    assert.equal(replies, (plan.owners.length - 1) * pass * steps)
    for (const [i, s] of stats.entries()) {
      const { start, end } = plan.owners[i]
      assert.equal(s.layerCalls, steps * pass * (end - start))
      assert.equal(s.expertCalls, s.layerCalls * 8)
      assert.equal(s.requests, i ? steps * pass : replies)
      assert.equal(s.shard.bytes, opened[i].bytes)
      assert.ok(
        s.peakCacheBytes <= (plan.owners[i].cacheBytes ?? 384 * 2 ** 20),
      )
    }
    console.log(
      JSON.stringify({
        id: reference.id,
        phase,
        sha256,
        chromium: browsers[0].browser().version(),
        contextTokens,
        owners: plan.owners.map(({ start, end, cacheBytes, ramBytes }) => ({
          start,
          end,
          cacheBytes,
          ramBytes,
        })),
        internetBytes: plan.internetBytes,
        transfers,
        opened,
        steps,
        pass,
        replies,
        stats,
        ...output,
      }),
    )
    return output
  }
  const opened = await activate(plan)
  await run('cold', plan, opened, 1, transfers)
  const warm = await run('warm', plan, opened, 2, [])

  // Only process a new chat terminator. Keep every stage's sequence state.
  const limit = 192 * 2 ** 20
  await a.evaluate((limit) => window.resizeCache(limit), limit)
  const extension = await a.evaluate((args) => window.generate(args), {
    prompt: [...warm.input, ...warm.tokens, 248046],
    maxTokens: 1,
    reusePrefix: true,
    stream: true,
  })
  assert.equal(extension.reusedTokens, steps)
  assert.deepEqual(extension.streamed, extension.tokens)
  const stats = await Promise.all(
    pages.map((p) => p.evaluate(() => window.stats())),
  )
  assert.equal(stats[0].cacheLimitBytes, limit)
  assert.ok(stats[0].cacheBytes <= limit)
  const baseline = 4 * steps + 2
  for (const [i, s] of stats.entries()) {
    assert.equal(s.requests, i ? baseline / 2 : baseline)
    assert.equal(s.layerCalls, (2 * steps + 1) * (i ? 1 : 38))
  }
  console.log(JSON.stringify({ phase: 'prefix', stats, ...extension }))

  // Remove B after at least one remote position, while the prompt is in flight.
  console.error('Disconnecting B during generation')
  await a.evaluate(
    ({ query, peer }) => {
      window.room.onPeer((e) => {
        if (e.type === 'left' && e.peer.peerId === peer) window.lost = true
      })
      window.pending = window.generate(query).then(
        () => null,
        (e) => e.message,
      )
    },
    { query, peer: ids[1] },
  )
  await a.waitForFunction((n) => window.replies >= n, baseline + 2, {
    timeout: 90000,
  })
  const start = performance.now()
  await b.evaluate(() => window.room.leave())
  await a.waitForFunction(() => window.lost)
  const failure = await a.evaluate(async () => ({
    error: await window.pending,
    replies: window.replies,
  }))
  assert.ok(failure.error)
  assert.ok(failure.replies < baseline + 2 * steps)
  console.log(
    JSON.stringify({
      phase: 'lost',
      elapsedMs: performance.now() - start,
      completedReplies: failure.replies - baseline,
      error: failure.error,
    }),
  )
  await Promise.all(pages.map((p) => p.evaluate(() => window.closeStage())))
  await Promise.all(
    [a, pages[2]].map((p) => p.evaluate(() => window.room.leave())),
  )

  // An explicit new host grant permits local execution from the verified original.
  const local = choose([{ ...laptops[0], ramBytes: disk ? 8.5e9 : 23e9 }])
  assert.equal(local.peerBytes, 0)
  assert.equal(local.required.length, 0)
  await run('local-replay', local, await activate(local), 1, [])
  await a.evaluate(() => window.closeStage())
} finally {
  await Promise.all(browsers.map((b) => b.close()))
  await relay.close()
  await server.close()
}
