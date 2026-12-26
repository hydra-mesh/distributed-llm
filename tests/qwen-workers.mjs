/** Exercise the static package directly, with no bundler or Hydra transport. */
import { chromium, firefox, webkit } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
const server = await preview({
  configFile: false,
  build: { outDir: 'lib' },
  preview: { host: '127.0.0.1' },
})
try {
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage()
      await page.goto(server.resolvedUrls.local[0] + 'browser.html')
      await page.setInputFiles(
        'input',
        process.env.MODEL ?? '../models/q4.gguf',
      )
      const result = await page.evaluate(async () => {
        const api = await import('./browser/index.js')
        const source = document.querySelector('input').files[0]
        const network = api.memoryNetwork(),
          host = network('a'),
          peer = network('b')
        const common = {
          context: 128,
          budgetBytes: 400 * 2 ** 20,
          session: api.newSessionId(),
        }
        const range = { start: 12, end: 24 }
        const spans = api.estimateStage(range, 128).spans
        // A provider with exactly the assigned shards, keyed by original offsets.
        const files = spans.map((s) =>
          source.slice(s.offset, s.offset + s.bytes),
        )
        const shards = {
          async read(offset, n) {
            const i = spans.findIndex(
              (s) => offset >= s.offset && offset + n <= s.offset + s.bytes,
            )
            if (i < 0) throw Error('Attempt to read outside shard')
            const at = offset - spans[i].offset
            return new Uint8Array(
              await files[i].slice(at, at + n).arrayBuffer(),
            )
          },
        }
        const unbind = api.serveStage({
          ...common,
          ...range,
          transport: peer,
          coordinator: 'a',
          source: shards,
        })
        try {
          const run = await api.generateStages({
            ...common,
            source,
            targets: [{ peer: 'b', ...range }],
            transport: host,
            generation: 1,
            prompt: [
              151644, 872, 198, 2507, 504, 220, 16, 311, 220, 16, 15, 304, 6364,
              13, 151645, 198, 151644, 77091, 198,
            ],
            maxTokens: 16,
          })
          return {
            ...run,
            shardBytes: files.reduce((sum, f) => sum + f.size, 0),
          }
        } finally {
          unbind()
          host.close()
          peer.close()
        }
      })
      assert.deepEqual(
        result.tokens,
        [
          8420, 525, 279, 5109, 504, 220, 16, 311, 220, 16, 15, 1447, 16, 198,
          17, 198,
        ],
      )
      assert.equal(result.metrics.requests, 34)
      assert.equal(result.metrics.owners[1].weightBytes, result.shardBytes)
      console.log(
        JSON.stringify({
          engine: engine.name(),
          version: browser.version(),
          ...result,
        }),
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
