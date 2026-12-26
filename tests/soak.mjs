import { chromium } from 'playwright'
import { preview } from 'vite'
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import assert from 'node:assert/strict'
const trials = Number(process.env.TRIALS ?? 30)
assert(Number.isInteger(trials) && trials >= 10 && trials <= 5000)
assert(process.env.MODEL, 'Set MODEL to pinned diagnostic Q4_K_M')
const server = await preview({ preview: { host: '127.0.0.1' } })
const browser = await chromium.launch()
const pss = async (cdp) => {
  let total = 0
  for (const { id } of (await cdp.send('SystemInfo.getProcessInfo'))
    .processInfo) {
    try {
      total += Number(
        readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(
          /^Pss:\s+(\d+)/m,
        )[1],
      )
    } catch {}
  }
  return total || null
}
const cdp = await browser.newBrowserCDPSession()
const samples = []
try {
  const page = await browser.newPage()
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForSelector('#start:enabled')
  await page.selectOption('#backend', '0')
  await page.setInputFiles('#file', process.env.MODEL)
  await page.fill('#runs', String(trials))
  const before = await pss(cdp)
  const time = performance.now()
  await page.evaluate(() => {
    window.notes = []
    const output = document.querySelector('#output')
    const body = document.querySelector('tbody')
    let latest = ''
    // The following trial may already have reset the live element when the
    // observer runs. Replay both streams in DOM mutation order.
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target === output)
          latest = record.addedNodes[0]?.textContent ?? ''
        else if (record.addedNodes.length) window.notes.push(latest)
      }
    })
    observer.observe(output, { childList: true })
    observer.observe(body, { childList: true })
  })
  await page.click('#start')
  let reference
  for (let i = 1; i <= trials; i++) {
    await page.waitForFunction(
      (n) =>
        document
          .querySelector('#summary')
          .textContent.includes('· ' + n + ' trials') ||
        !document.querySelector('#start').disabled,
      i,
      { timeout: 120000 },
    )
    assert(
      (await page.textContent('#summary')).includes('· ' + i + ' trials'),
      await page.textContent('#status'),
    )
    const row = await page.locator('tbody tr').first().allTextContents()
    assert.match(row.join(''), /PASS/)
    const output = await page.evaluate((n) => window.notes[n - 1], i)
    assert(output && output !== '—')
    if (i === 1) reference = output
    assert.equal(output, reference)
    samples.push({
      trial: i,
      elapsedMs: performance.now() - time,
      pssKiB: await pss(cdp),
      workers: page.workers().length,
    })
  }
  await page.waitForSelector('#start:enabled')
  const download = page.waitForEvent('download')
  await page.click('#export')
  const result = await download
  const { results } = JSON.parse(readFileSync(await result.path(), 'utf8'))
  assert.equal(results.length, trials)
  const series = results.map(({ totalMs, firstMs, timings }, i) => ({
    ...samples[i],
    totalMs,
    firstMs,
    tokens: timings.predicted_n,
    decode: timings.predicted_per_second,
  }))
  const terminated = performance.now()
  while (page.workers().length && performance.now() - terminated < 5000)
    await page.waitForTimeout(50)
  const detachMs = performance.now() - terminated
  assert.equal(page.workers().length, 0, 'Worker targets survived disposal')
  const released = await pss(cdp)
  const workers = page.workers().length
  await page.close()
  const closed = await pss(cdp)
  console.log(
    JSON.stringify({
      status: 'PASS',
      cpu: cpus()[0].model,
      version: browser.version(),
      model: results[0].sha,
      threads: results[0].actualThreads,
      before,
      released,
      detachMs,
      workers,
      closed,
      series,
    }),
  )
} finally {
  await browser.close()
  await server.close()
}
