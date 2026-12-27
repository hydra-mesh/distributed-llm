import { test } from 'node:test'
import assert from 'node:assert/strict'
import models from '../lab/catalog/models.json' with { type: 'json' }
import {
  hybridOptions,
  estimateProfile,
  assessProfiles,
} from '../src/advisor/index.ts'
import { change, hybridReceiver } from '../lab/moe/frames.mjs'
import { openFixture } from '../lab/moe/client.mjs'

const family = models.filter((m) => m.id.startsWith('Qwen3.6-35B-A3B-'))
const max = Number.MAX_SAFE_INTEGER

test('host can inspect offers without a scheduler decision', () => {
  assert.deepEqual(
    assessProfiles({
      devices: [],
      offers: [],
      outputTokens: 1,
      minQuality: 0,
      maxNoteMs: 100,
    }),
    [],
  )
})

test('all seven quantizations conserve weights and state across every split and expert move', () => {
  assert.equal(family.length, 7)
  for (const model of family) {
    for (const context of [8192, 131072]) {
      const total = estimateProfile(model, context).bytes
      for (let split = 1; split < 40; split++) {
        const plans = hybridOptions(model, context, split, [max, max])
        assert.equal(plans.length, split + 1)
        for (const p of plans) {
          assert.equal(p.kind, 'scenario')
          assert.equal(p.firstBytes + p.secondBytes, total)
          assert.equal(p.requestsPerPosition, 1 + p.banks)
          assert.equal(
            p.movedBytes,
            model.routedExpertBytes
              .slice(split - p.banks, split)
              .reduce((a, b) => a + b, 0),
          )
        }
        const mid = plans[Math.floor(split / 2)]
        assert.deepEqual(
          hybridOptions(model, context, split, [
            mid.firstBytes,
            mid.secondBytes,
          ]),
          [mid],
        )
        assert.deepEqual(
          hybridOptions(model, context, split, [
            mid.firstBytes - 1,
            mid.secondBytes,
          ]),
          [],
        )
      }
    }
  }
  assert.throws(() => hybridOptions(family[0], 512, 40, [max, max]))
  assert.throws(() => hybridOptions(family[0], 512, 1, [NaN, 1]))
  assert.throws(() =>
    hybridOptions(
      models.find((m) => m.layers !== 40),
      512,
      1,
      [max, max],
    ),
  )
})

function frame(pos, layer) {
  const raw = new Uint8Array(8208)
  const view = new DataView(raw.buffer)
  view.setUint16(14, pos, true)
  view.setUint32(0, layer ?? pos, true)
  if (layer !== undefined) raw.set([8, 1, 2, 3, 4, 5, 6, 7, 8], 4)
  return raw
}
test('reject duplicate changes, stale positions and wrong bank order', () => {
  const receive = hybridReceiver()
  assert.throws(() => change(0, 21))
  assert.throws(() => receive(change(1, 2)))
  receive(change(0, 2))
  assert.throws(() => receive(change(0, 1)))
  assert.throws(() => receive(frame(0, 19)))
  assert.throws(() => receive(frame(0)))
  const duplicate = frame(0, 18)
  duplicate[6] = 1
  assert.throws(() => receive(duplicate))
  receive(frame(0, 18))
  assert.throws(() => receive(frame(0, 18)))
  receive(frame(0, 19))
  receive(frame(0))
  assert.throws(() => receive(frame(0)))
  receive(change(1, 0))
  assert.throws(() => receive(frame(1, 19)))
  receive(frame(1))
  assert.throws(() => receive(frame(1)))
})

test('storage refusal propagates without contacting a peer or opening a worker', async () => {
  await assert.rejects(
    openFixture({
      openModel() {
        throw Error('Storage unavailable')
      },
      request() {
        assert.fail()
      },
    }),
    /Storage unavailable/,
  )
})

test('injected host cancels an outstanding request and rejects late work', async (t) => {
  const original = globalThis.Worker
  let terminated = 0,
    signal
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  globalThis.Worker = class {
    postMessage(data) {
      if (data.op === 'init') this.onmessage({ data: { result: true } })
      else if (data.op === 'generate')
        this.onmessage({ data: { payload: new Uint8Array(3) } })
      else assert.fail('Unexpected late reply')
    }
    terminate() {
      terminated++
    }
  }
  t.after(() => {
    if (original === undefined) delete globalThis.Worker
    else globalThis.Worker = original
  })
  const client = await openFixture({
    openModel: () => new Blob(['weights']),
    request(payload, s) {
      signal = s
      started.resolve()
      return pending.promise
    },
  })
  const result = client.call({ op: 'generate' })
  await started.promise
  await assert.rejects(client.call({ op: 'stats' }), /Busy/)
  client.close()
  assert.equal(signal.aborted, true)
  await assert.rejects(result, /Closed/)
  pending.resolve(new Uint8Array(3))
  await assert.rejects(client.call({ op: 'generate' }), /Closed/)
  assert.equal(terminated, 1)
})

import { readFile } from 'node:fs/promises'
async function rows(file) {
  return (
    await readFile(
      new URL('../lab/moe/results/' + file + '.jsonl', import.meta.url),
      'utf8',
    )
  )
    .trim()
    .split('\n')
    .map(JSON.parse)
}

test('published hybrid runs keep the reference output during three live reassignments', async () => {
  const results = await rows('hybrid')
  const baseline = await rows('reference')
  assert.deepEqual(
    results.map((r) => r.transport),
    ['webrtc', 'host'],
  )
  for (const r of results) {
    const ref = baseline.find((f) => f.id === r.id)
    assert.equal(r.sha256, ref.sha256)
    assert.deepEqual(r.tokens, ref.output)
    assert.equal(r.steps, ref.input.length + ref.output.length - 1)
    assert.equal(r.remoteCount, 192)
    assert.equal(r.requests, r.steps + 24 + 3)
    assert.equal(r.bytes, r.steps * 16400 + 24 * (8208 + 8 * 8192) + 18)
    assert.equal(r.owners[0].layerCalls, r.steps * 20)
    assert.equal(r.owners[1].layerCalls, r.steps * 20)
    for (const [j, banks] of [4, 1, 0].entries()) {
      const a = r.owners[0].changes[j]
      const b = r.owners[1].changes[j]
      assert.equal(a.pos, [4, 9, 13][j])
      assert.equal(a.pos, b.pos)
      assert.equal(a.banks, banks)
      assert.equal(b.banks, banks)
      assert.equal(
        r.owners[0].allowedBytes - a.allowedBytes,
        b.allowedBytes - r.owners[1].allowedBytes,
      )
      assert.equal(r.owners[0].allowedBytes - a.allowedBytes, banks * 486539264)
    }
  }
})

test('technical numbers are from the catalogued Q4 with separate prefill and decode measurements', async () => {
  const results = await rows('technical-q4')
  assert.deepEqual(
    results.map((r) => r.synthetic),
    [' 5, 6,', ' 17, 18, 19,'],
  )
  for (const r of results) {
    const pin = family.find((m) => m.quant === r.quant).files[0]
    assert.equal(r.sha256, pin.sha256)
    assert.equal(r.modelBytes, pin.bytes)
    assert.ok(
      r.decodeTokensPerSecond > 0 && r.firstMs > 0 && r.firstMs < r.elapsedMs,
    )
  }
})
