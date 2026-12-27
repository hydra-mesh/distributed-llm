import { verify } from '../moe/verify.mjs'
import { chromium } from 'playwright'
import { build, preview } from 'vite'
import { readFileSync, createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import data from '../models.json' with { type: 'json' }
const duration = Number(process.env.SOAK_SECONDS ?? 0)
const repeat = Number(process.env.REPEAT ?? 3)
assert.ok(Number.isInteger(duration) && duration >= 0 && duration <= 86400)
assert.ok(Number.isInteger(repeat) && repeat > 0 && repeat <= 10000)
const model = await verify()
console.error('Verified Q4')
const whisper = resolve('../models/whisper.bin')
const hash = createHash('sha256')
for await (const chunk of createReadStream(whisper)) hash.update(chunk)
assert.equal(hash.digest('hex'), data.whisper.sha256)
const cpp = resolve('../models/node_modules/@fugood/node-whisper-wasm')
assert.equal(
  JSON.parse(readFileSync(cpp + '/package.json')).version,
  '1.2.0-rc.3',
)
const routes = new Map(
  ['/whisper.bin', '/speech.pcm'].map((n) => [n, resolve('../models' + n)]),
)
for (const file of [
  'index.js',
  'worker.js',
  'wasm/whisper-node.js',
  'wasm/whisper-node.threads.js',
  'wasm/whisper-node.wasm',
  'wasm/whisper-node.threads.wasm',
])
  routes.set('/cpp/' + file, cpp + '/' + file)
const config = {
  root: resolve('lab/routing36'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  build: { target: 'es2023', assetsInlineLimit: 0 },
  plugins: [
    {
      name: 'fixtures',
      configurePreviewServer(s) {
        s.middlewares.use((req, res, next) => {
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
          const file = routes.get(req.url.split('?')[0])
          if (!file) return next()
          res.setHeader(
            'Content-Type',
            file.endsWith('.js')
              ? 'text/javascript'
              : file.endsWith('.wasm')
                ? 'application/wasm'
                : 'application/octet-stream',
          )
          createReadStream(file).pipe(res)
        })
      },
    },
  ],
}
await build(config)
const server = await preview({
  ...config,
  preview: {
    host: '127.0.0.1',
    port: duration ? 5422 : 5421,
    strictPort: true,
  },
})
const browser = await chromium.launch()
let timer
const memory = []
const cdp = await browser.newBrowserCDPSession()
async function sample() {
  if (process.platform !== 'linux') return
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const kib = processInfo.reduce(
    (sum, { id }) =>
      sum +
      Number(
        readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(
          /^Pss:\s+(\d+)/m,
        )[1],
      ),
    0,
  )
  memory.push(kib)
}
try {
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.setInputFiles('input', model)
  const refs = readFileSync('lab/moe/results/reference.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
  const ref = refs.find((r) => r.id === 'correction')
  await page.evaluate((loop) => window.start(loop), duration > 0)
  const start = performance.now()
  timer = setInterval(() => sample().catch(() => {}), 5000)
  console.error('Ready')
  for (
    let pass = 0;
    duration ? performance.now() - start < duration * 1000 : pass < repeat;
    pass++
  ) {
    const row = await page.evaluate(
      ({ ref, pass }) => window.run(ref.input, pass),
      { ref, pass },
    )
    assert.deepEqual(row.tokens, ref.output)
    assert.equal(row.finishReason, 'stop')
    assert.equal(row.calls, 41)
    assert.equal(row.routed, pass % 2 === 0 ? 36 : 0)
    assert.equal(row.remoteExpertCalls, 41 * 20 * 8 + row.routed * 8)
    assert.equal(row.localExpertCalls + row.remoteExpertCalls, 41 * 40 * 8)
    console.log(
      JSON.stringify({
        pass,
        browser: browser.version(),
        sha256: ref.sha256,
        ...row,
      }),
    )
  }
  const asr = await page.evaluate(() => window.done())
  assert.ok(asr.clips.length > 0 && asr.clips.every((c) => c.characters > 0))
  console.log(JSON.stringify({ asr, pssKiB: memory }))
} finally {
  clearInterval(timer)
  await browser.close()
  await server.close()
}
