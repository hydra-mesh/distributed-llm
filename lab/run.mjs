import { detail } from './detail.mjs'
import { pilotCounts } from './corpus.mjs'
import { revised } from './revised.mjs'
import { quality } from './cases.mjs'
import { chromium } from 'playwright'
import { readFileSync, writeFileSync, createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { cpus, release } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const suite = process.argv[2] || 'cpu'
if (
  ![
    'cpu',
    'quality',
    'memory',
    'precision',
    'large',
    'contention',
    'reserved',
    'recall',
    'asr',
    'admission',
    'marathon',
    'revised',
    'detail',
    'screen',
    'progress',
  ].includes(suite)
)
  throw Error('Unknown suite')
const base = process.env.MODELS || '../../models'
const esm = '../node_modules/@wllama/wllama/esm'
const manifest = JSON.parse(readFileSync('models.json'))
const files = {
  '/engine.js': esm + '/index.js',
  '/engine.wasm': esm + '/wasm/wllama.wasm',
  '/experiment.js': 'experiment.js',
}
for (const name of ['index.js', 'speech.js', 'meter.js', 'worker.js'])
  files['/fusion/' + name] = '../../audio-fusion/dist/' + name
for (const name of [
  'index.js',
  'worker.js',
  'wasm/whisper-node.js',
  'wasm/whisper-node.threads.js',
  'wasm/whisper-node.wasm',
  'wasm/whisper-node.threads.wasm',
])
  files['/cpp/' + name] = base + '/node_modules/@fugood/node-whisper-wasm/' + name
for (const name of ['whisper.bin', 'speech.pcm']) files['/' + name] = base + '/' + name
const server = createServer(({ url }, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  if (url === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<input type=file>')
  }
  if (!Object.hasOwn(files, url)) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader('Content-Type', url.endsWith('wasm') ? 'application/wasm' : 'text/javascript')
  createReadStream(files[url])
    .on('error', () => {
      res.writeHead(404)
      res.end()
    })
    .pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/chromium' })
const cdp = await browser.newBrowserCDPSession()
/** Proportional KiB across live Chromium processes exposed by CDP on Linux. */
async function pss() {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  return processInfo.reduce((sum, { id }) => {
    try {
      return (
        sum +
        Number(readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(/^Pss:\s+(\d+)/m)[1])
      )
    } catch {
      return sum
    }
  }, 0)
}
const report = { cpu: cpus()[0].model, linux: release(), browser: browser.version(), rows: [] }
const hashes = new Map()
/** Open a fresh isolated page and persist synthetic results as each request finishes. */
async function run(q, params, cases, extra) {
  const path = resolve(base, q + '.gguf')
  if (!hashes.has(q)) {
    const hash = createHash('sha256')
    for await (const b of createReadStream(path)) hash.update(b)
    hashes.set(q, hash.digest('hex'))
  }
  if (hashes.get(q) !== manifest[q].sha256) throw Error('Wrong model digest for ' + q)
  const page = await browser.newPage()
  const watchdog = setTimeout(
    () => void page.close().catch(() => {}),
    suite === 'marathon' ? 86400000 : 720000,
  )
  const row = { status: 'PARTIAL', q, sha: hashes.get(q), params, ...extra, requests: [] }
  report.rows.push(row)
  page.on('pageerror', (e) => console.error(e.message))
  try {
    await page.goto('http://127.0.0.1:' + server.address().port)
    await page.setInputFiles('input', path)
    await page.evaluate(async () => {
      window.lab = await import('/experiment.js')
    })
    if (extra.observe) await page.evaluate((cap) => lab.observe(cap), extra.capMiB)
    row.initialKiB = await pss()
    let sampling = false
    const timer = setInterval(async () => {
      if (sampling) return
      sampling = true
      try {
        row.sampledPeakKiB = Math.max(row.sampledPeakKiB || 0, await pss())
      } finally {
        sampling = false
      }
    }, 250)
    try {
      Object.assign(row, await page.evaluate((opts) => lab.load(opts), params))
    } finally {
      clearInterval(timer)
    }
    row.loadedKiB = await pss()
    row.workers = page.workers().length
    console.log(q, params, row.loadMs, row.logs)
    if (extra.observe) row.heapBytes = await page.workers()[0].evaluate(() => globalThis.capacity())
    if (extra.mix) await page.evaluate(({ asr, budgetMs }) => lab.compete(asr, budgetMs), extra)
    const cpu = async () =>
      (await cdp.send('SystemInfo.getProcessInfo')).processInfo.reduce(
        (sum, p) => sum + p.cpuTime,
        0,
      )
    const beforeCPU = await cpu()
    const beforeWork = performance.now()
    if (extra.recall) row.corpus = await pilotCounts(page, base)
    if (extra.recall) cases = await page.evaluate((sizes) => lab.recallCases(sizes), extra.recall)
    if (extra.screen) {
      row.progress = []
      await page.exposeFunction('recordProgress', (p) => {
        row.progress.push(p)
        save()
        console.log(p)
      })
      cases = [{ ...cases[1], screen: true }]
    }
    for (const c of cases) {
      let result
      const abort = extra.screen
        ? setTimeout(() => void page.close().catch(() => {}), 210000)
        : null
      try {
        result = await page.evaluate((c) => lab.chat(c), c)
      } finally {
        clearTimeout(abort)
      }
      row.requests.push({ id: c.id, ...result })
      save()
      console.log(c.id, result.text, result.timings)
    }
    row.cpuWorkSec = (await cpu()) - beforeCPU
    row.elapsedWorkMs = performance.now() - beforeWork
    if (extra.mix) row.competition = await page.evaluate(() => window.finish())
    row.endKiB = await pss()
    await page.evaluate(() => lab.unload())
    await page.waitForTimeout(500)
    row.unloadedKiB = await pss()
    row.status = row.requests.some((r) => r.stopReason) ? 'PARTIAL' : 'PASS'
  } catch (e) {
    row.status = 'FAIL'
    row.error = e.message
    console.error(e)
  } finally {
    clearTimeout(watchdog)
    await page.close()
    row.closedKiB = await pss()
  }
}
const common = { n_threads: 2, n_ctx: 2048, n_gpu_layers: 0, n_parallel: 1, seed: 42 }
const prompt = 'Vertel me in het Nederlands een verhaal over een draak.'
const repeat = Array.from({ length: 3 }, (_, i) => ({ id: 'trial' + i, prompt }))
function save() {
  writeFileSync(suite + '.json', JSON.stringify(report, null, 2) + '\n')
}
async function test(config = {}, cases = repeat, q = 'q4', extra = {}) {
  await run(q, { ...common, ...config }, cases, extra)
  save()
}
try {
  if (suite === 'memory') {
    for (const n_ctx of [2048, 8192, 16384, 32768, 65536, 98304, 131072])
      await test({ n_ctx }, [], 'q4', { observe: true })
    for (const cache of ['q8_0', 'q4_0'])
      await test(
        { n_ctx: 32768, cache_type_k: cache, cache_type_v: cache, flash_attn: true },
        repeat.slice(0, 1),
        'q4',
        { observe: true },
      )
    for (const capMiB of [1024, 512])
      await test({}, repeat.slice(0, 1), 'q4', { observe: true, capMiB })
  }
  if (suite === 'detail')
    await test({ n_threads: 4, n_batch: 256, n_ubatch: 128, reasoning: false }, detail, '4b')
  if (suite === 'revised')
    await test({ n_threads: 4, n_batch: 256, n_ubatch: 128, reasoning: false }, revised, '4b')
  if (suite === 'quality') await test({ n_threads: 4 }, quality)
  if (suite === 'large')
    await test({ n_threads: 4, n_batch: 256, n_ubatch: 128, reasoning: false }, quality, '4b')
  if (suite === 'precision')
    for (const q of ['q4', 'q5', 'q6', 'q8', 'fp16'])
      await test({ n_threads: 4 }, [...repeat, quality[1]], q)
  if (suite === 'progress')
    await test({ n_threads: 4, n_batch: 128, n_ubatch: 128 }, [], 'q4', {
      recall: [512],
      screen: true,
    })
  if (suite === 'asr') await test({ n_threads: 4 }, [], 'q4', { mix: true, asr: true })
  if (suite === 'reserved') {
    await test({ n_threads: 2 })
    await test({ n_threads: 2 }, repeat, 'q4', { mix: true, asr: true, budgetMs: 20000 })
  }
  if (suite === 'contention') {
    await test({ n_threads: 4 })
    await test({ n_threads: 4 }, repeat, 'q4', { mix: true })
    await test({ n_threads: 4 }, repeat, 'q4', { mix: true, asr: true, budgetMs: 60000 })
  }
  if (['admission', 'marathon', 'screen'].includes(suite)) {
    const config = {
      n_threads: 2,
      n_ctx: 131072,
      n_batch: 256,
      n_ubatch: 128,
      reasoning: false,
      n_ctx_checkpoints: 0,
      rpc_workers: 3,
    }
    if (suite === 'screen') await test(config, [], '4b', { recall: [120000], screen: true })
    else if (suite === 'marathon') await test(config, [], '4b', { recall: [120000] })
    else
      await test(
        config,
        [
          { id: 'probe', prompt: 'De code is VELD-73. Wat is de code?', cache: true, limit: 12 },
          {
            id: 'continuation',
            prompt: 'De code is VELD-73. Wat is de code? Geef enkel de code.',
            cache: true,
            limit: 12,
          },
        ],
        '4b',
      )
  }
  if (suite === 'recall') {
    await test({ n_ctx: 9216, n_threads: 4 }, [], 'q4', { recall: [2048, 8192] })
  }
  if (suite === 'cpu') {
    for (const n_threads of [1, 2, 4])
      await test({ n_threads }, [
        ...repeat,
        { id: 'cancel', prompt, cancel: true },
        { id: 'resume', prompt },
      ])
    for (const rpc_workers of [1, 2]) await test({ rpc_workers })
  }
} finally {
  await browser.close()
  server.close()
}
