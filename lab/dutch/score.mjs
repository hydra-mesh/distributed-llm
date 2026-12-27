import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { requests, scenes, direct } from './cases.mjs'
import { models } from './models.mjs'

const median = (values) => {
  const x = [...values].sort((a, b) => a - b)
  return (x[(x.length - 1) >> 1] + x[x.length >> 1]) / 2
}

// An independent note request for every gold-positive example separates
// the gate's omissions from the writer's. Invalid decisions count as incorrect.
export function score(input, reviews = {}) {
  const [host, loaded, ...rows] = input
  assert.equal(host.type, 'host')
  assert.deepEqual(host.model, models[host.key])
  assert.equal(loaded.type, 'loaded')
  assert.equal(loaded.config.modelBytes, host.model.bytes)
  return scoreResponses(rows, host.key, host.cache, reviews)
}

// Normalised fixed synthetic responses from either validated harness.
export function scoreResponses(rows, modelKey, cache, reviews = {}) {
  const combined = rows[0]?.task === 'direct'
  const expected = combined ? direct() : requests()
  const key =
    modelKey + (combined ? '-direct' : '') + (cache ? '-reuse' : '')
  assert.equal(rows.length, expected.length)
  const digest = createHash('sha256')
    .update(JSON.stringify(rows.map((r) => [r.id, r.task, r.answer])))
    .digest('hex')
  const review = reviews[key]
  if (review)
    assert.equal(
      digest,
      review.digest,
      'New answers need an independent review',
    )
  const gate = { noted: 0, skipped: 0, invalid: 0, misses: [] }
  const notes = {
    facts: 0,
    afterGate: 0,
    unsupported: 0,
    clean: 0,
    delivered: 0,
  }
  const accepted = new Set()
  for (const [i, row] of rows.entries()) {
    const { id, task, maxTokens } = expected[i]
    assert.equal(row.type, 'synthetic')
    assert.equal(row.id, id)
    assert.equal(row.task, task)
    assert.equal(typeof row.answer, 'string')
    if (!cache || i === 0) assert.equal(row.metrics.cachedTokens, 0)
    assert.ok(
      Number.isInteger(row.metrics.cachedTokens) &&
        row.metrics.cachedTokens >= 0 &&
        row.metrics.cachedTokens <= row.metrics.promptTokens,
    )
    assert.ok(
      row.metrics.generatedTokens > 0 &&
        row.metrics.generatedTokens <= maxTokens,
    )
    assert.ok(Number.isFinite(row.metrics.totalMs) && row.metrics.totalMs > 0)
    const { facts } = scenes.find((x) => x.id === id)
    if (task === 'direct') {
      const skip = /^nee[.!]?$/iu.test(row.answer.trim())
      if (!row.answer.trim()) {
        gate.invalid++
        gate.misses.push(id)
      } else if (skip === Boolean(facts.length)) gate.misses.push(id)
      else gate[skip ? 'skipped' : 'noted']++
      if (!facts.length || skip || !row.answer.trim()) continue
      accepted.add(id)
    }
    if (task === 'gate') {
      const answer = row.answer.trim().toUpperCase().replace(/[.!]$/, '')
      if (!['JA', 'NEE'].includes(answer)) gate.invalid++
      if (answer === 'JA') accepted.add(id)
      if (answer !== (facts.length ? 'JA' : 'NEE')) gate.misses.push(id)
      else gate[facts.length ? 'noted' : 'skipped']++
      continue
    }
    if (!review) continue
    const { hits, unsupported, usable } = review[id]
    assert.match(hits, /^[01]+$/)
    assert.equal(hits.length, facts.length)
    assert.equal(typeof unsupported, 'boolean')
    assert.equal(typeof usable, 'boolean')
    const hitCount = hits.split('1').length - 1
    notes.facts += hitCount
    if (accepted.has(id)) notes.afterGate += hitCount
    if (unsupported) notes.unsupported++
    if (usable) {
      assert.equal(unsupported, false)
      assert.equal(hitCount, facts.length)
      notes.clean++
      if (accepted.has(id)) notes.delivered++
    }
  }
  const latency = (task) =>
    median(
      rows.filter((row) => row.task === task).map((row) => row.metrics.totalMs),
    )
  return {
    key,
    digest,
    gate,
    notes: review ? notes : undefined,
    ...(combined
      ? { directMs: latency('direct') }
      : { gateMs: latency('gate'), noteMs: latency('note') }),
  }
}

if (import.meta.main) {
  const reviews = JSON.parse(
    readFileSync(new URL('./reviews.json', import.meta.url)),
  )
  for (const path of process.argv.slice(2)) {
    const input = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    console.log(JSON.stringify(score(input, reviews)))
  }
}
