/** Run against the public API bundled by Vite under a subpath. No prompts or generated text in reports. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir, cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFileSync, createReadStream } from 'node:fs'
import { build, preview } from 'vite'
import { chromium, firefox, webkit } from 'playwright'

const key = process.env.LOCAL_MODEL ?? 'q4'
const path = resolve(
  process.env.MODEL ?? join(process.env.MODELS ?? '../models', key + '.gguf'),
)
const manifest = JSON.parse(await readFile('lab/models.json', 'utf-8'))[key]
const digest = createHash('sha256')
for await (const chunk of createReadStream(path)) digest.update(chunk)
assert.equal(digest.digest('hex'), manifest.sha256)
const outDir = await mkdtemp(join(tmpdir(), 'llm-'))
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}
const config = {
  configFile: false,
  logLevel: 'error',
  base: '/local/',
  build: {
    outDir,
    rollupOptions: {
      input: 'src/local/index.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'api.js' },
    },
  },
}
await build(config)
const server = await preview({
  ...config,
  preview: { headers, host: '127.0.0.1', port: 0 },
})
const origin = 'http://127.0.0.1:' + server.httpServer.address().port
const cases = process.argv.slice(2)
try {
  for (const name of cases.length ? cases : ['chromium']) {
    const browser = await { chromium, firefox, webkit }[name].launch()
    try {
      const page = await browser.newPage()
      page.on('console', (m) => {
        if (process.env.DEBUG_LOCAL) {
          const message = m.text()
          if (message.startsWith('{"blocks":')) {
            console.error(message)
            if (process.env.RECALL_PROGRESS)
              appendFileSync(process.env.RECALL_PROGRESS, message + '\n')
          }
        }
      })
      page.on('pageerror', (e) => console.error(e.message))
      await page.goto(origin + '/local/api.js')
      await page.setContent('<input type=file>')
      await page.setInputFiles('input', path)
      const report = await page.evaluate(
        async ({
          threads,
          workers,
          contextSize,
          kv,
          repeat,
          backend,
          recall,
          recallTimeoutMs,
          failover,
          large,
        }) => {
          const { loadLocal } = await import('/local/api.js')
          const model = document.querySelector('input').files[0]
          const options = {
            model,
            threads,
            workers,
            contextSize,
            kv,
            backend,
            timeoutMs: recall.length ? recallTimeoutMs : 300000,
          }
          const expect = async (promise, code) => {
            try {
              await promise
            } catch (e) {
              if (e.code === code) return
              throw e
            }
            throw Error('Expected ' + code)
          }
          let worker
          if (failover) {
            const Original = Worker
            globalThis.Worker = class extends Original {
              constructor(...args) {
                super(...args)
                worker = this
              }
            }
          }
          const start = performance.now()
          const abort = new AbortController()
          const loading = loadLocal({ ...options, signal: abort.signal })
          setTimeout(() => abort.abort(), 50)
          await expect(loading, 'CANCELLED')
          const cancelLoadMs = performance.now() - start
          const gpu = await navigator.gpu?.requestAdapter().catch(() => null)
          const rejectedGPU = !gpu
          if (rejectedGPU)
            await expect(loadLocal({ model, backend: 'webgpu' }), 'BACKEND')
          const s = await loadLocal(options)
          try {
            const prompt =
              'Geef één korte Nederlandse sessienotitie. Mira geeft de zilveren sleutel aan Noor. Correctie: aan Daan. De poort blijft dicht.'
            const args = { prompt, maxTokens: large ? 64 : 16 }
            const read = async (opts) => {
              let text = ''
              for await (const part of s.generate(opts)) text += part
              return text
            }
            const reference = await read(args)
            if (!reference) throw Error('Missing output')
            const cold = s.metrics
            if (
              cold.cachedTokens !== 0 ||
              !cold.generatedTokens ||
              cold.generatedTokens > args.maxTokens
            )
              throw Error('Invalid initial counts')
            // Recurrent state may require a full replay even for an identical prefix.
            if (large) {
              if (s.config.architecture !== 'qwen35' || s.config.layers !== 32)
                throw Error('Expected the pinned 32-layer Qwen3.5 model')
              const replay = await read(args)
              if (
                !replay.trim() ||
                !s.metrics.generatedTokens ||
                s.metrics.generatedTokens > args.maxTokens ||
                s.metrics.promptTokens !== cold.promptTokens
              )
                throw Error('Invalid large-model replay')
              const second = s.metrics
              const t = performance.now()
              await s.dispose()
              const releaseMs = performance.now() - t
              await expect(s.generate(args).next(), 'CLOSED')
              return {
                mode: 'large-smoke',
                isolated: crossOriginIsolated,
                jspi: 'Suspending' in WebAssembly,
                config: s.config,
                cancelLoadMs,
                cold,
                second,
                releaseMs,
                rejectedGPU,
                exactReplay: reference === replay,
                mentionsCorrectRecipient: /\bDaan\b/i.test(reference),
                mentionsFormerRecipient: /\bNoor\b/i.test(reference),
              }
            }
            const beforeCancel = kv === 'f16' ? undefined : await read(args)
            const t = performance.now()
            const cancel = new AbortController()
            const stream = s.generate({ ...args, signal: cancel.signal })
            await stream.next()
            await expect(s.generate(args).next(), 'BUSY')
            const firstCancel = performance.now()
            cancel.abort()
            await expect(stream.next(), 'CANCELLED')
            const cancelMs = performance.now() - firstCancel
            const trials = []
            for (let i = 0; i < repeat; i++) {
              const output = await read(args)
              if (!output) throw Error('Missing replay')
              trials.push({
                ...s.metrics,
                matchedCold: output === reference,
                matchedWarm:
                  beforeCancel === undefined
                    ? undefined
                    : output === beforeCancel,
              })
            }
            const replayMs = performance.now() - t
            await expect(
              read({ ...args, prompt: ' test'.repeat(contextSize + 128) }),
              'CONTEXT',
            )
            const matchedReset =
              (await read({ ...args, cache: false })) === reference
            const reset = s.metrics
            if (
              reset.cachedTokens !== 0 ||
              reset.promptTokens !== cold.promptTokens
            )
              throw Error('Incorrect cache accounting')
            if (
              s.config.architecture === 'qwen2' &&
              !trials.every(
                (t) =>
                  t.cachedTokens > 0 && t.promptTokens === cold.promptTokens,
              )
            )
              throw Error('Qwen2 prefix was not reused')
            await expect(
              read({ ...args, maxTokens: contextSize - cold.promptTokens + 1 }),
              'CONTEXT',
            )
            const long = []
            for (const n of recall) {
              const prefix =
                'De geheime code is VELD-73.' +
                ' We wandelen verder. De regen valt. De bomen wuiven in de wind. Niemand zegt iets.'.repeat(
                  n,
                )
              for (const q of [
                'Wat is de geheime code?',
                'Geef enkel de geheime code.',
              ]) {
                const answer = await read({
                  prompt: prefix + ' ' + q,
                  maxTokens: 24,
                })
                long.push({
                  blocks: n,
                  ...s.metrics,
                  containsCode: answer.includes('VELD-73'),
                  exact: answer.trim() === 'VELD-73',
                })
                console.debug(JSON.stringify(long.at(-1)))
              }
            }
            let recovery, releaseMs
            if (failover) {
              const pending = s.generate(args).next()
              const failedAt = performance.now()
              const notify = worker.onerror.bind(worker)
              worker.terminate()
              notify(new ErrorEvent('error'))
              await expect(pending, 'RUNTIME')
              const detectionMs = performance.now() - failedAt
              const release = performance.now()
              await s.dispose()
              releaseMs = performance.now() - release
              const replacement = await loadLocal(options)
              try {
                let replay = '',
                  firstValidMs
                for await (const part of replacement.generate(args)) {
                  firstValidMs ??= performance.now() - failedAt
                  replay += part
                }
                if (replay !== reference)
                  throw Error('Different output after worker replacement')
                recovery = {
                  detectionMs,
                  reloadMs: replacement.config.initMs,
                  firstValidMs,
                  totalMs: performance.now() - failedAt,
                  matched: true,
                }
              } finally {
                await replacement.dispose()
              }
            }
            const t2 = performance.now()
            await s.dispose()
            releaseMs ??= performance.now() - t2
            await expect(s.generate(args).next(), 'CLOSED')
            return {
              isolated: crossOriginIsolated,
              jspi: 'Suspending' in WebAssembly,
              config: s.config,
              cancelLoadMs,
              cold,
              cancelMs,
              replayMs,
              exactReplay:
                matchedReset &&
                trials.every((row) => row.matchedCold) &&
                (beforeCancel === undefined || beforeCancel === reference),
              matchedBeforeCancel:
                beforeCancel === undefined
                  ? undefined
                  : beforeCancel === reference,
              matchedReset,
              trials,
              reset,
              releaseMs,
              long,
              rejectedGPU,
              recovery,
            }
          } finally {
            await s.dispose()
          }
        },
        {
          threads: +(process.env.THREADS ?? 2),
          workers: +(process.env.WORKERS ?? 0),
          contextSize: +(process.env.CTX ?? 2048),
          failover: process.env.FAILOVER === '1',
          large: key === '4b',
          backend: process.env.BACKEND ?? 'cpu',
          recallTimeoutMs: Number(process.env.RECALL_TIMEOUT_MS ?? 900000),
          recall: JSON.parse(process.env.RECALL ?? '[]'),
          kv: process.env.KV ?? 'f16',
          repeat: +(process.env.REPEAT ?? 1),
        },
      )
      console.log(
        JSON.stringify({
          name,
          platform: process.platform,
          cpu: cpus()[0].model,
          version: browser.version(),
          key,
          ...manifest,
          ...report,
        }),
      )
      if (report.exactReplay === false) process.exitCode = 1
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
  await rm(outDir, { recursive: true })
}
