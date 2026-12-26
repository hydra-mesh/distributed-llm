// Fixed synthetic transcript. Only publish counts, timings and factual checks.
import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdir, stat, link, mkdtemp, rm } from 'node:fs/promises'
import models from '../catalog/models.json' with { type: 'json' }

const dir = resolve(process.env.MODELS ?? '../models')
const profiles = [9, 4].map((n) =>
  models.find((m) => m.id === 'Qwen3.5-' + n + 'B-Q4_K_M'),
)
await mkdir(dir, { recursive: true })
const paths = []
for (const p of profiles) {
  const f = p.files[0]
  const path = resolve(dir, f.sha256 + '.gguf')
  const tmp = await mkdtemp(resolve(dir, 'switch-'))
  try {
    const exists = await stat(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    const src = exists ? path : resolve(tmp, 'weights')
    if (!exists) {
      if (!process.argv.includes('--download')) throw Error('Missing ' + path)
      execFileSync('curl', ['-fsSL', '--retry', '2', '-o', src, f.source], {
        stdio: 'inherit',
      })
    }
    const digest = createHash('sha256')
    for await (const bytes of createReadStream(src)) digest.update(bytes)
    assert.equal(digest.digest('hex'), f.sha256)
    if (!exists) await link(src, path)
    paths.push(path)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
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
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.goto(server.resolvedUrls.local[0] + 'index.js')
  await page.setContent('<input type=file multiple>')
  await page.setInputFiles('input', paths)
  const result = await page.evaluate(async (models) => {
    const { loadLocal, adviseProfiles } = await import('/index.js')
    const files = document.querySelector('input').files
    const transcript = 'DM: De sleutel is van zilver. Noor krijgt hem.'
    const update = ' DM: Correctie, Daan krijgt hem. Noor krijgt niets.'
    const ask = ' Wie krijgt de sleutel? Antwoord met één naam.'
    const invoke = async (s, story, maxTokens = 16) => {
      let text = ''
      for await (const part of s.generate({
        prompt: story + ask,
        maxTokens,
        temperature: 0,
        cache: false,
      }))
        text += part
      return { text, metrics: s.metrics }
    }
    const open = async (i) =>
      loadLocal({
        model: files[i],
        backend: 'cpu',
        contextSize: 2048,
        threads: 2,
        workers: i === 0 ? 2 : 0,
        timeoutMs: 480000,
      })
    const offers = [],
      reference = []
    // Calibrate the exact replay on each device profile before injecting a lower budget.
    for (const i of [1, 0]) {
      const s = await open(i)
      try {
        const long = await invoke(
          s,
          transcript +
            update +
            ' Geef ook de volledige geschiedenis van de sleutel in vijf zinnen.',
        )
        const { text, metrics: m } = await invoke(s, transcript + update)
        if (!text.trim()) throw Error('No calibration output')
        const model = models[i]
        reference[i] = text
        offers.push({
          route: 'local',
          id: model.id,
          model,
          contextTokens: 2048,
          workers: s.config.workers,
          owners: [
            { id: 'one', threads: 2, end: model.layers, extraRamBytes: 1e9 },
          ],
          promptTokens: m.promptTokens,
          sample: {
            quality: 1,
            throughTokens: Math.max(
              long.metrics.promptTokens + long.metrics.generatedTokens,
              m.promptTokens + m.generatedTokens,
            ),
            setupMs: s.config.initMs,
            prefillPerSecond: m.prefillPerSecond,
            decodePerSecond: m.decodePerSecond,
          },
        })
      } finally {
        await s.dispose()
      }
    }
    // The incumbent is imposed by this fault-injection test. Both candidates have
    // equal synthetic quality to isolate the effect of budget loss.
    const old = await open(0)
    let before
    try {
      before = await invoke(old, transcript)
      if (!before.text.trim()) throw Error('Empty initial answer')
    } catch (e) {
      await old.dispose()
      throw e
    }
    const policy = (ramBytes) =>
      adviseProfiles({
        devices: [
          {
            id: 'one',
            threads: 2,
            jspi: 'Suspending' in WebAssembly,
            ramBytes,
          },
        ],
        offers,
        active: { id: models[0].id, cachedTokens: 0 },
        outputTokens: 16,
        minQuality: 0,
        maxNoteMs: 480000,
        minSavingMs: 480000,
      })
    const initial = policy(9e9),
      after = policy(5e9),
      exhausted = policy(2e9)
    const start = performance.now()
    await old.dispose()
    const closedMs = performance.now() - start
    if (
      initial.action !== 'keep' ||
      after.action !== 'switch' ||
      after.selected !== models[1].id ||
      exhausted.action !== 'pause'
    )
      throw Error(
        'Unexpected plans ' + JSON.stringify([initial, after, exhausted]),
      )
    const session = await open(1)
    try {
      const { text, metrics } = await invoke(session, transcript + update)
      return {
        initial: initial.action,
        after: after.action,
        exhausted: exhausted.action,
        options: after.options,
        closedMs,
        setupMs: session.config.initMs,
        replay: metrics,
        elapsedMs: performance.now() - start,
        matched: text === reference[1],
        mentionsFormer: /\bNoor\b/i.test(before.text),
        corrected: /\bDaan\b/i.test(text),
        onlyCorrect: text.trim().replace(/[.!]$/, '') === 'Daan',
      }
    } finally {
      await session.dispose()
    }
  }, profiles)
  console.log(JSON.stringify({ version: browser.version(), ...result }))
  assert.ok(
    result.matched &&
      result.replay.cachedTokens === 0 &&
      result.replay.generatedTokens > 0,
  )
} finally {
  await browser.close()
  await server.close()
}
