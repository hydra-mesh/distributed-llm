import { chromium } from 'playwright'
import { createReadStream, statSync, readFileSync, readdirSync } from 'node:fs'
import { cpus } from 'node:os'
import { serve } from './storage-site.mjs'
import assert from 'node:assert/strict'

// Sample the browser tree on Linux. PSS includes code and shared mappings pro rata.
function sample(pid) {
  try {
    const dir = '/proc/' + pid
    const children = new Set()
    for (const thread of readdirSync(dir + '/task')) {
      try {
        const ids = readFileSync(
          dir + '/task/' + thread + '/children',
          'utf8',
        ).trim()
        if (ids) for (const id of ids.split(/\s+/)) children.add(id)
      } catch {}
    }
    const pss = readFileSync(dir + '/smaps_rollup', 'utf8').match(
      /^Pss:\s+(\d+)/m,
    )
    return (
      Number(pss[1]) / 1024 + [...children].reduce((n, c) => n + sample(c), 0)
    )
  } catch {
    return 0
  }
}

const model = process.env.MODEL ?? '../models/q4.gguf'
assert.equal(statSync(model).size, 491400032)
const plugin = {
  name: 'fixture',
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
      if (req.url !== '/fixture.gguf') return next()
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Length', statSync(model).size)
      createReadStream(model).pipe(res)
    })
  },
}

await serve(
  'tests/storage-benchmark.html',
  async (url) => {
    const report = {
      platform: process.platform,
      cpu: cpus()[0].model,
      rows: [],
    }
    let reference
    for (const order of [
      ['native', 'legacy', 'storage'],
      ['storage', 'legacy', 'native'],
    ]) {
      for (const backend of order) {
        if (process.env.STORAGE_ONLY && backend !== 'storage') continue
        const server = await chromium.launchServer({ headless: true })
        try {
          const browser = await chromium.connect(server.wsEndpoint())
          report.chromium = browser.version()
          const page = await browser.newPage()
          page.on('pageerror', console.error)
          await page.goto(url)
          const pid = server.process().pid
          const base = sample(pid)
          let peak = base
          const timer = setInterval(
            () => (peak = Math.max(peak, sample(pid))),
            100,
          )
          try {
            const { answer, ...row } = await page.evaluate(
              (b) => window.measure(b),
              backend,
            )
            reference ??= answer
            assert.equal(answer, reference)
            report.rows.push({
              ...row,
              baselinePssMiB: base || null,
              peakPssMiB: peak || null,
              equal: true,
            })
            console.error(backend, 'PASS', Math.round(row.initMs) + 'ms')
          } finally {
            clearInterval(timer)
          }
          await browser.close()
        } finally {
          await server.close()
        }
      }
    }
    console.log(JSON.stringify(report, null, 2))
  },
  [plugin],
)
