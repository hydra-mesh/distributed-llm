import { chromium, firefox, webkit } from 'playwright'
import { build, preview } from 'vite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

// Tiny deterministic fixture, never hit a public model host in CI.
const bytes = Buffer.alloc(262145, 42)
const sha = createHash('sha256').update(bytes).digest('hex')
const outDir = await mkdtemp(join(tmpdir(), 'hydra-cache-'))
const config = {
  configFile: false,
  publicDir: false,
  build: { outDir, rollupOptions: { input: 'tests/cache.html' } },
  logLevel: 'error',
}
let server
try {
  await build(config)
  server = await preview({
    ...config,
    preview: { host: '127.0.0.1', port: 5223 },
  })
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launchPersistentContext('', { headless: true })
    try {
      const page = await browser.newPage()
      let count = 0
      await page.route('**/fixture', (route) => {
        count++
        return route.fulfill({
          body: count === 2 ? Buffer.alloc(bytes.length) : bytes,
        })
      })
      await page.goto(server.resolvedUrls.local[0] + 'tests/cache.html')
      const result = await page.evaluate(
        async ({ sha, bytes }) => {
          const { acquire } = window
          const model = { sha, bytes, url: '/fixture' }
          const open = async (cold) => {
            const progress = []
            const a = await acquire(model, {
              cold,
              progress: (p) => progress.push(p),
            })
            if (a.file.size !== bytes || progress.at(-1) !== 100)
              throw Error('wrong size or progress')
            return a.source
          }
          const first = await open(false)
          const cached = await open(false)
          let corrupt = false
          try {
            await open(true)
          } catch (e) {
            corrupt = String(e).includes('SHA-256')
          }
          const after = await open(false)
          return { first, cached, corrupt, after }
        },
        { sha, bytes: bytes.length },
      )
      assert.deepEqual(result, {
        first: 'network',
        cached: 'OPFS',
        corrupt: true,
        after: 'OPFS',
      })
      assert.equal(count, 2)
      console.log(
        JSON.stringify({
          status: 'PASS',
          browser: engine.name(),
          version: await page.evaluate(() => navigator.userAgent),
          count,
          ...result,
        }),
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  await server?.close()
  await rm(outDir, { recursive: true, force: true })
}
