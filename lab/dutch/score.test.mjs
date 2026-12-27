import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { score } from './score.mjs'
import { scenes } from './cases.mjs'
import reviews from './reviews.json' with { type: 'json' }

function rows(key) {
  return readFileSync(
    new URL('./results/' + key + '.jsonl', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

test('published evidence is complete, ordered and bound to the reviewed answers', () => {
  const keys = readdirSync(new URL('./results/', import.meta.url))
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => file.slice(0, -6))
  assert.deepEqual(keys.sort(), Object.keys(reviews).sort())
  for (const key of keys) {
    const measured = score(rows(key), reviews)
    assert.equal(measured.key, key)
    assert.ok(measured.notes.afterGate <= measured.notes.facts)
    assert.ok(measured.notes.delivered <= measured.gate.noted)
  }
})

test('incomplete requests, duplicate rows and new answers reject stale scores', () => {
  const input = rows('q4')
  assert.throws(() => score(input.slice(0, -1), reviews))
  input[2].answer = 'JA'
  assert.throws(() => score(input, reviews), /independent review/)
  input[2] = input[3]
  assert.throws(() => score(input))
})

test('a malformed gate never silently counts as a correct negative', () => {
  const input = rows('q4')
  for (const row of input.filter((row) => row.task === 'gate')) {
    row.answer = scenes.find((scene) => scene.id === row.id).facts.length
      ? ' Ja! '
      : 'nee.'
  }
  assert.deepEqual(score(input).gate, {
    noted: 5,
    skipped: 5,
    invalid: 0,
    misses: [],
  })
  input.find((row) => row.id === 'snack').answer = 'NEE, niet nu'
  assert.deepEqual(score(input).gate, {
    noted: 5,
    skipped: 4,
    invalid: 1,
    misses: ['snack'],
  })
})

test('single-call abstention omits missed facts and never rewards a false positive', () => {
  const [host, loaded, ...rows] = rowsForDirect()
  const input = [host, loaded, ...rows]
  const { digest, gate, key } = score(input)
  assert.equal(key, 'q4-direct')
  assert.equal(gate.noted, 0)
  assert.equal(gate.skipped, 5)
  assert.equal(score(input, { [key]: { digest } }).notes.delivered, 0)
  rows.find((row) => row.id === 'snack').answer = 'JA'
  assert.equal(score(input).gate.skipped, 4)
})

function rowsForDirect() {
  const [host, loaded, ...all] = rows('q4')
  return [
    host,
    loaded,
    ...all
      .filter((row) => row.task === 'gate')
      .map((row) => ({ ...row, task: 'direct', answer: 'NEE.' })),
  ]
}
