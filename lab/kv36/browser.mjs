import { chromium } from 'playwright'
import { qwen36Memory } from '../../src/advisor/qwen36.ts'
import { fileURLToPath } from 'node:url'

const modules = new Map(
  [
    'lab/kv36/check.mjs',
    'src/runtime/qwen/layout.mjs',
    'src/runtime/qwen/decoder.mjs',
    'src/runtime/qwen/tensors.mjs',
  ].map((path) => [
    '/' + path,
    fileURLToPath(new URL('../../' + path, import.meta.url)),
  ]),
)
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  // Only the test modules are served. No traffic leaves the browser.
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html>',
      })
    if (path === '/worker.mjs')
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
     import {validate} from '/lab/kv36/check.mjs'
     self.onmessage=({data})=>self.postMessage(validate(data))
   `,
      })
    if (modules.has(path))
      return route.fulfill({
        contentType: 'text/javascript',
        path: modules.get(path),
      })
    return route.abort()
  })
  await page.goto('https://kv36.test/')
  const results = await page.evaluate(
    (bytes) =>
      new Promise((resolve, reject) => {
        const worker = new Worker('/worker.mjs', { type: 'module' })
        worker.onmessage = ({ data }) => resolve(data)
        worker.onerror = (e) => reject(Error(e.message))
        worker.postMessage(bytes)
        setTimeout(() => reject(Error('Timeout')), 180000)
      }),
    qwen36Memory(131072, 0, 40, 0).kvBytes,
  )
  console.log(
    JSON.stringify(
      {
        ...results,
        chromium: browser.version(),
        platform: process.platform,
        arch: process.arch,
      },
      null,
      2,
    ),
  )
} finally {
  await browser.close()
}
