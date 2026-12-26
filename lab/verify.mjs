/** Check structural integrity and matched-run assumptions for selected evidence files. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { targets } from './detail.mjs'
import { quality } from './cases.mjs'
const manifest = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)))
for (const path of process.argv.slice(2)) {
  const report = JSON.parse(readFileSync(path))
  const suite = basename(path, '.json')
  const expected = {cpu:5, precision:5, contention:3, reserved:2, memory:11}
  assert.equal(report.rows.length,expected[suite] ?? 1)
  assert(report.browser && report.cpu)
  for (const row of report.rows) {
    assert.equal(row.sha, manifest[row.q].sha256)
    if (row.capMiB === 512) {
      assert.equal(row.status, 'FAIL')
      assert.match(row.error, /bad_alloc/)
      continue
    }
    if (suite === 'screen' && row.status === 'PARTIAL') {
      assert(row.requests[0]?.stopReason)
      assert(row.progress[0].total >= 120000)
    } else assert.equal(row.status, 'PASS')
    assert(row.isolated && row.jspi)
    assert.equal(row.threads, row.params.n_threads)
    assert(row.loadedKiB > row.initialKiB)
    if (suite === 'detail') {
      assert.equal(row.q, '4b')
      assert.deepEqual(row.requests.map((req) => req.id), Object.keys(targets))
      for (const req of row.requests) {
        assert.equal(req.timings.cache_n, 0)
        assert(req.text.trim() && req.totalMs >= req.firstMs && req.firstMs > 0)
      }
    }
    if (['quality', 'large', 'revised'].includes(suite)) {
      assert.deepEqual(row.requests.map((req) => req.id), quality.map((c) => c.id))
    }
    if (['cpu', 'contention', 'precision', 'reserved'].includes(suite)) {
      const trials = row.requests.filter((r) => r.id.startsWith('trial'))
      assert.equal(trials.length, 3)
      for (const t of trials) {
        assert.equal(t.timings.prompt_n, 46)
        assert.equal(t.timings.cache_n, 0)
        assert.equal(t.text, trials[0].text)
        assert(t.text && t.totalMs >= t.firstMs && t.firstMs > 0)
      }
    }
    if (suite === 'cpu') {
      assert.equal(row.requests[0].text, report.rows[0].requests[0].text)
      if (!row.params.rpc_workers) {
        const [cancel, resume] = row.requests.slice(-2)
        assert(cancel.cancelMs >= 0)
        assert(resume.text.startsWith(cancel.text))
        assert.equal(resume.text, row.requests[0].text)
      }
    }
    if (suite === 'recall' || suite === 'marathon') {
      assert.equal(row.requests.length,row.recall.length * 2)
      for (const [i,r] of row.requests.entries()) {
        const {prompt_n, cache_n}=r.timings
        assert(prompt_n + cache_n >= row.recall[Math.floor(i/2)])
      }
    }
    if (row.progress) {
      assert(row.progress.length > 0)
      let last = 0
      for (const p of row.progress) {
        assert(p.processed >= last && p.processed <= p.total)
        assert.equal(p.cache, 0)
        last = p.processed
      }
    }
  }
  console.log(path, 'verified', report.rows.length)
}
