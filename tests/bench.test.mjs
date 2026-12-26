import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importedRows, cells, schema } from '../src/bench/report.ts'

const row = {
  model: 'test',
  quant: 'Q4',
  suite: 'local',
  backend: 'cpu',
  actualThreads: 1,
  gpuLayers: 0,
  ctx: 2048,
  source: 'local',
  readMs: 45,
  initMs: 11,
  batchId: 3,
  timings: { predicted_per_second: 1 },
  status: 'PASS',
}
const parse = (results) => importedRows(JSON.stringify({ schema, results }))

test('bounded report import preserves measurements, drops text, ignores unmeasured failures', () => {
  const results = Array.from({ length: 110 }, (_, i) => ({
    ...row,
    batchId: i,
    extra: 'private',
  }))
  const { rows } = parse([...results, { status: 'FAIL', code: 'integrity' }])
  assert.equal(rows.length, 100)
  assert.deepEqual(rows[0], cells(results[10], 'Import'))
  assert(!JSON.stringify(rows).includes('private'))
  assert.throws(() => parse(Array(10001).fill(null)))
  for (const timings of ['unsafe', 42, false, []])
    assert.throws(() => parse([{ ...row, timings }]))
})

test('reproducible report mutations reject malformed measurements before rendering', () => {
  let seed = 77583
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  const fields = [
    'model',
    'quant',
    'suite',
    'backend',
    'actualThreads',
    'ctx',
    'source',
    'batchId',
    'readMs',
    'initMs',
    'status',
  ]
  const values = [null, '<svg>', [], true, -1, {}, '\u0000', 'x'.repeat(49)]
  for (let i = 0; i < 500; i++) {
    const changed = {
      ...row,
      [fields[next() % fields.length]]: values[next() % values.length],
    }
    assert.throws(
      () => parse([changed]),
      /Invalid measurement/,
      JSON.stringify({ seed, changed }),
    )
    assert.equal(parse([row]).rows.length, 1)
  }
})

test('room totals do not enter local throughput columns', () => {
  const report = {
    schema: 'hydra.stages/1',
    model: 'stories260K',
    remoteCount: 2,
    generatedTokens: 64,
    ttftMs: 5,
    elapsedMs: 500,
    requests: 128,
    bytes: 70656,
  }
  const parsed = importedRows(JSON.stringify(report))
  assert.equal(parsed.stage, true)
  assert.deepEqual(parsed.rows[0], [
    'stories260K',
    '3',
    '64',
    '5',
    '128.00',
    '128',
    '70656',
    'No',
  ])
  assert.throws(() => importedRows(JSON.stringify({ ...report, elapsedMs: 0 })))
})
