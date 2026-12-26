/** Slow local UI qualification. Pass the pinned Q4 model. No network model downloads. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { setTimeout as sleep } from 'node:timers/promises'
import { preview } from 'vite'

const server = process.env.URL
  ? null
  : await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch()
const p = await browser.newPage()
const weights = []
const releases = []
p.on('request', (request) => {
  if (/huggingface|\.gguf/.test(request.url())) weights.push(request.url())
})
p.on('pageerror', console.error)
try {
  await p.goto(process.env.URL ?? server.resolvedUrls.local[0])
  await p.waitForSelector('#start:enabled')
  await p.selectOption('#backend', '0')
  await p.click('summary')
  await p.setInputFiles('#file', process.env.MODEL ?? '../models/q4.gguf')
  await p.click('#importModel')
  await p.waitForSelector('#stop:disabled', { timeout: 90000 })
  assert.match(await p.textContent('#status'), /Verified/)
  await p.waitForSelector('#erase:enabled')
  for (const suite of ['cache', 'recovery', 'context', 'concurrent']) {
    await p.selectOption('#suite', suite)
    await p.click('#start')
    await p.waitForSelector('#stop:disabled', { timeout: 300000 })
    assert.match(await p.textContent('#status'), /Finished/)
    // Playwright receives target detach notifications after Worker.terminate() returns.
    const start = performance.now()
    const observed = p.workers().length
    while (p.workers().length && performance.now() - start < 5000)
      await sleep(50)
    const remaining = p.workers().length
    releases.push({
      suite,
      observed,
      remaining,
      observedAfterMs: performance.now() - start,
    })
    assert.equal(remaining, 0, JSON.stringify(releases))
    assert.match(await p.textContent('#usage'), /tokens/)
  }
  await p.click('#erase')
  await p.waitForFunction(() =>
    document.querySelector('#cache').textContent.includes('Not cached'),
  )
  const download = p.waitForEvent('download')
  await p.click('#export')
  const json = await readFile(await (await download).path(), 'utf8')
  assert(!/Mira|Daan|gguf|https|\.wasm/.test(json))
  const report = JSON.parse(json)
  const { results } = report
  assert.equal(results.length, 5)
  assert(results.every((row) => row.status === 'PASS' && row.source === 'OPFS'))
  assert(results[2].replayFirstMs > 0)
  assert(results[3].timings.prompt_n > 500)
  assert(results[4].audio.frames > 0)
  assert.deepEqual(weights, [])
  console.log(
    JSON.stringify({
      status: 'PASS',
      chromium: browser.version(),
      releases,
      report,
    }),
  )
} finally {
  await browser.close()
  await server?.close()
}
