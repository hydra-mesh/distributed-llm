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
  for (const name of ['results', 'soak', 'five-hours']) {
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
    if (name === 'five-hours') {
      const first = passes[0],
        last = passes.at(-1)
      assert.ok(last.atMs + last.elapsedMs - first.atMs >= 18_000_000)
      assert.equal(passes.length, 156)
      assert.equal(last.remoteCount, 22464)
      assert.equal(asr.clips.length, 70)
      assert.ok(asr.clips[0].atMs <= first.atMs)
      assert.ok(asr.clips.at(-1).atMs + asr.clips.at(-1).ms >= last.atMs)
      assert.ok(pssKiB.length >= 3600)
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

test('all seven complete GGUFs match both native runs in two browser stages', async () => {
  const manifests = JSON.parse(await read('serial36/parts.json'))
  const results = (await read('serial36/results.jsonl'))
    .trim()
    .split('\n')
    .map(JSON.parse)
  const profiles = models.filter((m) => m.id.startsWith('Qwen3.6-35B-A3B-'))
  assert.equal(profiles.length, 7)
  const expected = profiles.map((m) => m.quant).sort()
  assert.deepEqual(Object.keys(manifests).sort(), expected)
  assert.deepEqual(results.map((r) => r.quant).sort(), expected)
  assert.deepEqual(
    manifests['UD-Q4_K_M'],
    JSON.parse(await read('moe/parts-q4.json')),
  )
  for (const { quant, first, second, browser } of results) {
    const model = profiles.find((m) => m.quant === quant)
    const manifest = manifests[quant]
    assert.equal(manifest.sha256, model.files[0].sha256)
    assert.equal(manifest.parts.length, 41)
    assert.equal(manifest.sha256ByPart.length, 41)
    let offset = 0
    for (const [part, length] of [
      model.sharedBytes,
      ...model.blockBytes,
    ].entries()) {
      assert.deepEqual(manifest.parts[part], { part, offset, length })
      assert.match(manifest.sha256ByPart[part], /^[a-f0-9]{64}$/)
      offset += length
    }
    assert.equal(offset, model.bytes)
    assert.equal(browser.quant, quant)
    assert.equal(browser.rows.length, 2)
    assert.equal(browser.stats.length, 2)
    for (const rows of [first, second]) {
      assert.deepEqual(
        rows.map((r) => r.id),
        ['mini', 'correction'],
      )
      for (const [i, r] of rows.entries()) {
        assert.equal(r.modelBytes, model.bytes)
        assert.equal(r.sha256, manifest.sha256)
        assert.equal(r.quant, quant)
        assert.equal(r.mmap, true)
        assert.deepEqual(r.input, first[i].input)
        const b = browser.rows[i]
        assert.equal(b.id, r.id)
        assert.deepEqual(b.tokens, r.output)
        assert.equal(b.synthetic, r.synthetic)
        assert.equal(b.synthetic, i ? 'Daan' : ' 5, 6,')
        assert.equal(b.matched, true)
      }
    }
    assert.equal(
      browser.stats.reduce((n, s) => n + s.shard.bytes, 0),
      model.bytes,
    )
    for (const s of browser.stats) {
      assert.equal(s.requests, 57)
      assert.equal(s.layerCalls, 20 * s.requests)
      assert.equal(s.expertCalls, 8 * s.layerCalls)
      assert.ok(s.peakCacheBytes > 0 && s.peakCacheBytes <= 384 * 2 ** 20)
    }
  }
})
