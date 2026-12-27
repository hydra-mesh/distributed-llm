import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { qwen36Memory } from '../src/advisor/qwen36.ts'
import models from '../lab/catalog/models.json' with { type: 'json' }

const read = (file) =>
  readFile(new URL('../lab/' + file, import.meta.url), 'utf8')

// Evidence checks only. The heavy probes run separately, without peer-network.
test('recorded 35B full KV tests cover every attention head in Node and Chromium', async () => {
  for (const file of ['results', 'browser']) {
    const row = JSON.parse(await read('kv36/' + file + '.json'))
    assert.equal(row.status, 'PASS')
    assert.equal(row.positions, 131072)
    assert.equal(
      row.expectedBytes,
      qwen36Memory(row.positions, 0, 40, 0).kvBytes,
    )
    assert.equal(row.scratchBytes, row.positions * 8)
    assert.equal(row.perLayer.length, 10)
    for (const [i, l] of row.perLayer.entries()) {
      assert.equal(l.layer, 4 * i + 3)
      assert.equal(l.heads, 16)
      assert.ok(l.maxError >= 0 && l.maxError < 2e-6)
    }
  }
})

test('recorded Q4, Q5, Q6 and Q8 expert sample errors respect independent reference tolerances', async () => {
  const rows = (await read('quant36/results.jsonl'))
    .trim()
    .split('\n')
    .map(JSON.parse)
  assert.deepEqual(
    rows.map((r) => r.quant),
    ['UD-Q4_K_M', 'UD-Q5_K_M', 'UD-Q6_K', 'Q8_0'],
  )
  for (const row of rows) {
    const model = models.find((m) => m.id === 'Qwen3.6-35B-A3B-' + row.quant)
    assert.equal(row.headerSHA256, model.headerSHA256)
    assert.equal(row.layer, 20)
    assert.equal(new Set(row.ids).size, 8)
    assert.ok(row.ids.every((i) => Number.isInteger(i) && i >= 0 && i < 256))
    assert.ok(
      row.sampleBytes > 0 && row.sampleBytes < model.blockBytes[row.layer],
    )
    for (const v of [row.maxExpertRelativeL2, row.mixedRelativeL2])
      assert.ok(v >= 0 && v < 1e-5)
  }
})
test('recorded software WebGPU batches match pinned layout and shader', async () => {
  await import('../lab/gpu36/check.mjs')
})

test('recorded concurrent Q4 sessions preserve output across expert ownership changes', async () => {
  const reference = (await read('moe/results/reference.jsonl'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .find((x) => x.id === 'correction')
  for (const name of ['results', 'soak']) {
    const passes = (await read('routing36/' + name + '.jsonl'))
      .trim()
      .split('\n')
      .map(JSON.parse)
    const { asr, pssKiB } = passes.pop()
    assert.ok(passes.length >= 1)
    if (name === 'results') assert.equal(passes.length, 3)
    else {
      assert.ok(passes.at(-1).atMs + passes.at(-1).elapsedMs >= 300000)
      assert.ok(pssKiB.length > 0 && pssKiB.every((kib) => kib > 0))
      assert.ok(asr.ticks > 0 && asr.largestGapMs > 0)
    }
    const clips = asr.clips ?? [asr]
    assert.ok(clips.length > 0)
    for (const clip of clips)
      assert.ok(clip.characters > 0 && clip.ms > 0 && clip.audioSec > 0)
    let cumulative = 0
    for (const [i, row] of passes.entries()) {
      assert.equal(row.sha256, reference.sha256)
      assert.equal(row.pass, i)
      assert.deepEqual(row.tokens, reference.output)
      assert.equal(row.finishReason, 'stop')
      assert.equal(row.calls, reference.input.length + reference.output.length)
      assert.equal(row.routed, i % 2 ? 0 : 36)
      cumulative += row.routed * 8
      assert.equal(row.remoteCount, cumulative)
      assert.equal(row.remoteExpertCalls, (20 * row.calls + row.routed) * 8)
      assert.equal(
        row.localExpertCalls + row.remoteExpertCalls,
        row.calls * 40 * 8,
      )
      assert.ok(row.cache.every((bytes) => bytes <= 384 * 2 ** 20))
    }
  }
})
