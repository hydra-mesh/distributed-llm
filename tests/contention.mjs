/** Repeat the phase-one contention protocol through the installed-style static API. */
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { createReadStream, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import manifest from '../lab/models.json' with { type: 'json' }

const fusion = process.env.FUSION ?? '../audio-fusion'
const revision = execFileSync('git', ['-C', fusion, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim()
assert.equal(revision, '6daa4dc4feeca9144a597feb6b330b07e4ca9e2f')
const models = process.env.MODELS ?? '../models'
const asr = process.env.ASR === '1'
for (const key of asr ? ['q4', 'whisper'] : ['q4']) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(
    join(models, key === 'q4' ? 'q4.gguf' : 'whisper.bin'),
  ))
    hash.update(part)
  assert.equal(hash.digest('hex'), manifest[key].sha256)
}

// Only explicitly named fixtures are served, on loopback.
const routes = {
  '/experiment.js': 'lab/experiment.js',
  '/engine.js': 'node_modules/@wllama/wllama/esm/index.js',
  '/browser/index.js': 'lib/browser/index.js',
}
for (const f of readdirSync('lib/browser/assets'))
  routes['/browser/assets/' + f] = 'lib/browser/assets/' + f
for (const f of ['index.js', 'speech.js', 'meter.js', 'worker.js'])
  routes['/fusion/' + f] = join(fusion, 'dist', f)
if (asr) {
  const pkg = join(models, 'node_modules/@fugood/node-whisper-wasm')
  assert.equal(
    JSON.parse(readFileSync(join(pkg, 'package.json'))).version,
    '1.2.0-rc.3',
  )
  for (const f of [
    'index.js',
    'worker.js',
    'wasm/whisper-node.js',
    'wasm/whisper-node.threads.js',
    'wasm/whisper-node.wasm',
    'wasm/whisper-node.threads.wasm',
  ])
    routes['/cpp/' + f] = join(pkg, f)
  for (const f of ['whisper.bin', 'speech.pcm'])
    routes['/' + f] = join(models, f)
}
const server = createServer(({ url }, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  if (url === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<input type=file>')
  }
  const path = url.split('?')[0]
  if (!Object.hasOwn(routes, path)) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader(
    'Content-Type',
    path.endsWith('.wasm')
      ? 'application/wasm'
      : path.endsWith('.js')
        ? 'text/javascript'
        : 'application/octet-stream',
  )
  createReadStream(routes[path])
    .on('error', () => res.destroy())
    .pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const browser = await chromium.launch()
const cdp = await browser.newBrowserCDPSession()
const samples = []
let polling = false
const timer = setInterval(async () => {
  if (polling) return
  polling = true
  try {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    const sum = processInfo.reduce((sum, { id }) => {
      try {
        return (
          sum +
          Number(
            readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(
              /^Pss:\s+(\d+)/m,
            )[1],
          )
        )
      } catch {
        return sum
      }
    }, 0)
    if (sum) samples.push(sum)
  } catch {
  } finally {
    polling = false
  }
}, 500)
try {
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.setInputFiles('input', join(models, 'q4.gguf'))
  await page.evaluate(async () => {
    window.api = await import('/browser/index.js')
    window.lab = await import('/experiment.js')
    window.config = {
      model: document.querySelector('input').files[0],
      threads: 2,
      backend: 'cpu',
      contextSize: 2048,
    }
    window.session = await api.loadLocal(config)
    window.request = async () => {
      let result = ''
      for await (const text of session.generate({
        prompt:
          'Mira geeft de sleutel aan Noor. Correctie: aan Daan. Wie krijgt de sleutel?',
        cache: false,
        temperature: 0,
        maxTokens: 16,
      }))
        result += text
      if (!result.trim()) throw Error('Missing output')
      return result
    }
    window.reference = await request()
  })
  const rows = []
  for (const mode of asr
    ? ['solo', 'mix', 'second', 'whisper']
    : ['solo', 'mix', 'second']) {
    samples.length = 0
    const row = await page.evaluate(async (mode) => {
      if (mode === 'mix' || mode === 'whisper')
        await lab.compete(mode === 'whisper', 240000)
      const gaps = []
      let tick = performance.now()
      const watch = setInterval(() => {
        const t = performance.now()
        gaps.push(t - tick)
        tick = t
      }, 20)
      let second
      const trials = []
      try {
        for (let i = 0; i < 3; i++) {
          const start = performance.now()
          const extra = mode === 'second' ? api.loadLocal(config) : undefined
          const [answer, other] = await Promise.all([request(), extra])
          second = other
          trials.push({
            ...session.metrics,
            matched: answer === reference,
            combinedMs: performance.now() - start,
            otherInitMs: other?.config.initMs,
          })
          await other?.dispose()
          second = undefined
        }
      } finally {
        clearInterval(watch)
        await second?.dispose()
      }
      const work =
        mode === 'mix' || mode === 'whisper' ? await window.finish() : undefined
      if (work?.asr?.result !== undefined) {
        work.asr.completed = true
        delete work.asr.result
      }
      return {
        mode,
        trials,
        work,
        uiTicks: gaps.length,
        maxTickMs: Math.max(...gaps),
      }
    }, mode)
    assert.ok(row.trials.every((t) => t.matched && t.generatedTokens > 0))
    if (row.work) assert.ok(row.work.frames > 0)
    rows.push({
      ...row,
      samples: samples.length,
      peakPssKiB: Math.max(...samples),
    })
  }
  await page.evaluate(() => session.dispose())
  console.log(
    JSON.stringify(
      {
        schemaVersion: 1,
        task: 'llm-contention',
        cpu: cpus()[0].model,
        chromium: browser.version(),
        model: manifest.q4.sha256,
        fusion: revision,
        threads: 2,
        rows,
      },
      null,
      2,
    ),
  )
} finally {
  clearInterval(timer)
  await browser.close()
  server.close()
}
