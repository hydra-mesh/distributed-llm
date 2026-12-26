import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { serve } from './storage-site.mjs'
import models from '../src/models.json' with { type: 'json' }

await serve('tests/storage-example.html', async (url) => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.setInputFiles('input', process.env.MODEL ?? '../models/q4.gguf')
    const report = await page.evaluate(
      (sha) => window.consume(document.querySelector('input').files[0], sha),
      models[0].sha,
    )
    assert.equal(report.streamed, models[0].bytes)
    assert.ok(report.generated > 0)
    console.log(
      JSON.stringify({ version: browser.version(), status: 'PASS', ...report }),
    )
  } finally {
    await browser.close()
  }
})
