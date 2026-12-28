import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { createReadStream, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import data from '../models.json' with { type: 'json' }

// Isolate the same browser ASR workload from both language-model workers.
const root = resolve('../models')
const cpp = root + '/node_modules/@fugood/node-whisper-wasm'
assert.equal(
  JSON.parse(readFileSync(cpp + '/package.json')).version,
  '1.2.0-rc.3',
)
assert.equal(
  createHash('sha256')
    .update(readFileSync(root + '/whisper.bin'))
    .digest('hex'),
  data.whisper.sha256,
)
const browser = await chromium.launch()
const server = createServer((req, res) => {
  const name = req.url.split('?')[0]
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  if (name === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<!doctype html>')
  }
  if (name === '/speech.pcm' || name === '/whisper.bin')
    return createReadStream(root + name).pipe(res)
  if (
    [
      '/cpp/index.js',
      '/cpp/worker.js',
      '/cpp/wasm/whisper-node.js',
      '/cpp/wasm/whisper-node.threads.js',
      '/cpp/wasm/whisper-node.wasm',
      '/cpp/wasm/whisper-node.threads.wasm',
    ].includes(name)
  ) {
    res.setHeader(
      'Content-Type',
      name.endsWith('.js') ? 'text/javascript' : 'application/wasm',
    )
    return createReadStream(cpp + name.slice(4)).pipe(res)
  }
  res.writeHead(404).end()
})
try {
  const cdp = await browser.newBrowserCDPSession()
  const page = await browser.newPage()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  await page.goto('http://127.0.0.1:' + server.address().port + '/')
  await page.evaluate(async () => {
    const { initWhisper } = await import('/cpp/index.js')
    window.asr = await initWhisper({
      filePath: location.origin + '/whisper.bin',
      useGpu: false,
      maxModelBytes: 600000000,
    })
    window.pcm = new Float32Array(
      await (await fetch('/speech.pcm')).arrayBuffer(),
    )
  })
  for (let clip = 1; clip <= 6; clip++) {
    const characters = await page.evaluate(async () => {
      const { result } = await window.asr.transcribeData(window.pcm, {
        language: 'en',
        maxThreads: 2,
        temperature: 0,
        temperatureInc: 0,
        bestOf: 1,
        beamSize: 1,
      }).promise
      return result.trim().length
    })
    assert.ok(characters > 0)
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    const pssKiB = processInfo.reduce(
      (sum, { id }) =>
        sum +
        Number(
          readFileSync('/proc/' + id + '/smaps_rollup', 'utf8').match(
            /^Pss:\s+(\d+)/m,
          )[1],
        ),
      0,
    )
    console.log(
      JSON.stringify({ clip, characters, pssKiB, browser: browser.version() }),
    )
  }
  await page.evaluate(() => window.asr.release())
} finally {
  server.close()
  await browser.close()
}
