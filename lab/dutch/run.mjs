// Run from the repository root after npm ci (prepares the static browser build).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { createReadStream, existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { preview } from 'vite'
import { chromium } from 'playwright'
import { requests, direct } from './cases.mjs'
import { models } from './models.mjs'

const key = process.argv[2]
const cache = process.argv.includes('--reuse')
const suite = process.argv.includes('--direct') ? direct() : requests()
assert.ok(Object.hasOwn(models, key), 'Expected a pinned model key')
const model = models[key]
const dir = resolve(process.env.MODELS ?? '../models')
const path = resolve(dir, key + '.gguf')

async function verify(file) {
  assert.equal((await stat(file)).size, model.bytes)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  assert.equal(hash.digest('hex'), model.sha256)
}

if (!existsSync(path) && process.argv.includes('--download')) {
  await mkdir(dir, { recursive: true })
  const tmp = await mkdtemp(resolve(dir, 'dutch-'))
  try {
    const file = resolve(tmp, 'download')
    execFileSync('curl', [
      '-fsSL',
      '--retry',
      '2',
      '--output',
      file,
      model.source,
    ])
    await verify(file)
    await link(file, path)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
} else await verify(path)

const server = await preview({
  configFile: false,
  build: { outDir: 'lib/browser' },
  preview: {
    host: '127.0.0.1',
    port: 0,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
})
const print = (row) => console.log(JSON.stringify(row))
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto(server.resolvedUrls.local[0] + 'index.js')
  await page.setContent('<input type=file>')
  await page.setInputFiles('input', path)
  const opts = {
    backend: 'cpu',
    threads: 2,
    workers: Number(process.env.WORKERS ?? model.workers),
    contextSize: 2048,
    kv: 'f16',
    timeoutMs: 480000,
  }
  print({
    type: 'host',
    cache,
    key,
    model,
    cpu: cpus()[0].model,
    chromium: browser.version(),
    opts,
  })
  const config = await page.evaluate(async (opts) => {
    const { loadLocal } = await import('/index.js')
    window.session = await loadLocal({
      ...opts,
      model: document.querySelector('input').files[0],
    })
    return session.config
  }, opts)
  try {
    assert.equal(config.modelBytes, model.bytes)
    print({ type: 'loaded', config })
    for (const { id, task, prompt, maxTokens } of suite) {
      // Only generated responses to the hard-coded synthetic stimuli are reported.
      const row = await page.evaluate(
        async (request) => {
          let answer = ''
          for await (const text of session.generate(request)) answer += text
          return { answer, metrics: session.metrics }
        },
        { prompt, maxTokens, temperature: 0, seed: 42, cache },
      )
      print({ type: 'synthetic', id, task, ...row })
      assert.ok(row.metrics.generatedTokens > 0)
    }
  } finally {
    await page.evaluate(() => session.dispose())
  }
} finally {
  await browser?.close()
  await server.close()
}
