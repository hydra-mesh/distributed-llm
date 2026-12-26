/** Built-site keyboard, accessibility, privacy, import, presets and browser layout checks. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { createRequire } from 'node:module'

const server = process.env.URL
  ? null
  : await preview({ preview: { host: '127.0.0.1', port: 0 } })
const url = process.env.URL ?? server.resolvedUrls.local[0]
const browser = await chromium.launch()
const page = await browser.newPage({ reducedMotion: 'reduce' })
const errors = []
const weights = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (request) => {
  if (/huggingface|\.gguf|\.wasm|\.bin/.test(request.url()))
    weights.push(request.url())
})

async function checkLayout(name) {
  await page.addScriptTag({
    path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
  })
  const violations = await page.evaluate(async () => {
    await document.fonts.ready
    const result = await axe.run(document)
    return result.violations.map((v) => [
      v.id,
      v.nodes.map((n) => [n.target, n.failureSummary]),
    ])
  })
  assert.deepEqual(violations, [], JSON.stringify(violations))
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 900 })
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    if (process.env.SHOTS)
      await page.screenshot({
        path: '/tmp/bench-' + name + width + '.png',
        fullPage: true,
      })
  }
  await page.addStyleTag({
    content: 'body.hydra, input, button, select { font-size: 32px }',
  })
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
}

try {
  await page.goto(url)
  await page.waitForSelector('#start:enabled')
  await checkLayout('local')
  await page.locator('#probe').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('#probe:enabled')
  await page.keyboard.press('Tab')
  await page.waitForSelector('#suite:focus-visible')
  assert.equal(
    await page
      .locator('#suite')
      .evaluate((e) => getComputedStyle(e).outlineStyle),
    'solid',
  )
  await page.selectOption('#suite', 'compare')
  assert(await page.isDisabled('#backend'))
  await page.selectOption('#suite', 'local')
  await page.selectOption('#backend', '0')
  await page.setInputFiles('#file', {
    name: 'secret-name.gguf',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('bad'),
  })
  await page.locator('#start').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() =>
    document.querySelector('#status').textContent.includes('SHA-256'),
  )
  const row = {
    model: 'test',
    quant: 'Q4',
    suite: 'local',
    backend: 'cpu',
    actualThreads: 1,
    gpuLayers: 0,
    ctx: 2048,
    source: 'local',
    readMs: 45,
    initMs: 11,
    batchId: 3,
    timings: { predicted_per_second: 1 },
    status: 'PASS',
  }
  const upload = async (model) =>
    page.setInputFiles('#report', {
      name: 'results.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schema: 'hydra.local/2',
          results: [{ ...row, model }],
        }),
      ),
    })
  await upload('<img onerror=alert()>')
  await page.waitForFunction(() =>
    document.querySelector('#reportStatus').textContent.includes('Choose'),
  )
  assert.equal(await page.locator('tbody tr').count(), 0)
  await upload('importedCanary')
  await page.waitForSelector('tbody tr')
  const download = page.waitForEvent('download')
  await page.click('#export')
  const data = await readFile(await (await download).path(), 'utf8')
  assert(!/importedCanary|secret-name|gguf|Mira|Daan/.test(data))
  assert.equal(JSON.parse(data).results[0].code, 'integrity')
  await page.click('.rooms a:last-child')
  await page.waitForFunction(() =>
    document.querySelector('#preset').textContent.includes('3 browsers'),
  )
  await page.selectOption('#kind', 'qwen')
  await checkLayout('stage')
  assert.deepEqual(weights, [])
  assert.deepEqual(errors, [])
  await page.selectOption('#mode', '1')
  await page.click('#run')
  assert.match(await page.textContent('#status'), /exact Qwen/)
  await page.selectOption('#kind', 'story')
  await page.click('#run')
  await page.waitForSelector('#distribution:visible')
  assert.equal(await page.locator('#layers span').count(), 5)
  const report = page.waitForEvent('download')
  await page.click('#export')
  const saved = await readFile(await (await report).path())
  const metrics = JSON.parse(saved.toString())
  assert(!('tokens' in metrics || 'story' in metrics))
  await page.goto(url)
  await page.waitForSelector('#start:enabled')
  await page.setInputFiles('#report', {
    name: 'stage.json',
    mimeType: 'application/json',
    buffer: saved,
  })
  await page.waitForSelector('#stageRows tr')
  assert.match(await page.textContent('#stageRows'), /stories260K/)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      status: 'PASS',
      chromium: browser.version(),
      url,
      axe: 'local + stage',
      widths: [320, 375, 1280],
    }),
  )
} finally {
  await browser.close()
  await server?.close()
}
