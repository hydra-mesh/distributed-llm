import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import manifest from '../lab/moe/parts-q4.json' with { type: 'json' }

async function results(path) {
  return (
    await readFile(
      new URL('../lab/' + path + '.jsonl', import.meta.url),
      'utf8',
    )
  )
    .trim()
    .split('\n')
    .map(JSON.parse)
}

// Replay evidence checks only. The live 22 GB run is opt-in via lab/chain/run.mjs.
test('recorded Q4 chain matches independent Dutch references before and after restart', async () => {
  const runs = await results('chain/results')
  assert.deepEqual(
    runs.map((r) => r.id),
    ['correction', 'wiki'],
  )
  assert.deepEqual(
    runs.map((r) => r.stored),
    [[], [39, 40]],
  )
  const remote = manifest.parts.slice(39)
  const bytes = remote.reduce((n, p) => n + p.length, 0)
  assert.equal(runs[0].transfer.bytes, bytes)
  assert.equal(
    runs[0].transfer.requests,
    remote.reduce((n, p) => n + Math.ceil(p.length / (124 * 1024)), 0),
  )
  assert.equal(runs[1].transfer, null)
  for (const [i, r] of runs.entries()) {
    const ref = (
      await results(i ? 'moe/results/direct' : 'moe/results/reference')
    ).find((f) => f.id === r.id)
    assert.equal(r.sha256, manifest.sha256)
    assert.equal(ref.sha256, r.sha256)
    assert.deepEqual(r.input, ref.input)
    assert.deepEqual(r.tokens, ref.output)
    assert.equal(r.text, ref.synthetic)
    assert.equal(r.finishReason, 'stop')
    assert.equal(r.steps, r.input.length + r.tokens.length)
    assert.equal(r.internetBytes, 0)
    assert.ok(r.totalMs >= r.elapsedMs && r.elapsedMs >= r.firstMs)
    assert.deepEqual(
      r.opened.flatMap((o) => o.parts),
      manifest.parts.map((p) => p.part),
    )
    assert.equal(r.opened[1].bytes, bytes)
    let selected = 0
    for (const [j, s] of r.stats.entries()) {
      assert.equal(s.requests, r.steps)
      assert.equal(s.shard.bytes, r.opened[j].bytes)
      assert.equal(s.shard.base, j ? remote[0].offset : 0)
      assert.equal(s.layerCalls, (j ? 2 : 38) * r.steps)
      assert.equal(s.expertCalls, 8 * s.layerCalls)
      assert.equal(s.sharedCalls, s.layerCalls)
      assert.ok(s.peakCacheBytes <= 384 * 1024 * 1024)
      selected += s.hitBytes + s.expertBytes
    }
    assert.equal(selected, 611516416 * r.steps)
  }
})
