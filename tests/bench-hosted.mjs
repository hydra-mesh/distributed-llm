/** Check actual hosted scripts, COI service worker, OPFS and inference after Pages publishes. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const site = process.env.URL ?? 'https://hydra-mesh.github.io/distributed-llm/'
const browser = await chromium.launch()
const page = await browser.newPage()
const workers = new Set()
const wasm = new Set()
let downloads = 0
page.on('worker', (worker) => {
  const url = new URL(worker.url())
  if (url.href.startsWith(site)) workers.add(url.pathname)
})
page.context().on('response', (response) => {
  const url = new URL(response.url())
  if (
    url.href.startsWith(site) &&
    url.pathname.endsWith('.wasm') &&
    response.ok()
  )
    wasm.add(url.pathname)
})
page.on('request', (request) => {
  if (/\.gguf/.test(request.url())) downloads++
})
try {
  const entry = new URL(site)
  if (process.env.REVISION)
    entry.searchParams.set('revision', process.env.REVISION)
  await page.goto(entry.href)
  await page.waitForFunction(
    () =>
      crossOriginIsolated &&
      navigator.serviceWorker.controller &&
      document.querySelector('#suite') &&
      !document.querySelector('#start').disabled,
  )
  assert.equal(downloads, 0)
  await page.selectOption('#backend', '0')
  await page.selectOption('#suite', 'cache')
  if (!process.env.DOWNLOAD) {
    await page.click('summary')
    await page.setInputFiles('#file', process.env.MODEL ?? '../models/q4.gguf')
    await page.click('#importModel')
    await page.waitForSelector('#stop:disabled', { timeout: 120000 })
    assert.match(await page.textContent('#status'), /Verified/)
  }
  await page.click('#start')
  await page.waitForSelector('#stop:disabled', { timeout: 600000 })
  assert.match(await page.textContent('#status'), /Finished/)
  const download = page.waitForEvent('download')
  await page.click('#export')
  const json = await readFile(await (await download).path(), 'utf8')
  const { results, isolated } = JSON.parse(json)
  assert(isolated)
  assert.deepEqual(
    results.map((r) => r.source),
    [process.env.DOWNLOAD ? 'network' : 'OPFS', 'OPFS'],
  )
  assert(
    results.every(
      (r) =>
        r.status === 'PASS' &&
        r.actualThreads === 2 &&
        r.timings.predicted_n > 0,
    ),
  )
  assert(workers.size > 0, 'Expected hosted JavaScript worker')
  assert(wasm.size > 0, 'Expected hosted WASM response')
  await page.locator('summary').evaluate((e) => (e.parentElement.open = true))
  await page.click('#erase')
  await page.waitForFunction(() =>
    document.querySelector('#cache').textContent.includes('Not cached'),
  )
  console.log(
    JSON.stringify({
      status: 'PASS',
      site,
      chromium: browser.version(),
      isolated,
      workers: [...workers],
      wasm: [...wasm],
      downloads,
      results,
    }),
  )
} finally {
  await browser.close()
}
