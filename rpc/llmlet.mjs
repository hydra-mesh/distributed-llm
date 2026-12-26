// Run only against the pinned LLMlet demo in an isolated localhost browser.
import {chromium} from 'playwright'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'

const [, , workspace, model] = process.argv
const require = createRequire(resolve(workspace, 'package.json'))
const {PeerServer} = require('peer')
const relay = PeerServer({host:'127.0.0.1', port:9288})
const server = createServer((req,res) => {
  const name = req.url.split('?')[0].slice(1) || 'index.html'
  if (!['index.html','llmlet.js','llmlet-mod.js','llmlet-mod.wasm','peerjs.min.js'].includes(name)) {
    res.writeHead(404).end()
    return
  }
  let source = readFileSync(resolve(workspace, name === 'peerjs.min.js'
    ? 'node_modules/peerjs/dist/peerjs.min.js' : 'llmlet-demo/docs/' + name))
  if (name === 'index.html') source = source.toString()
    .replace(/<link[^>]+>/g,'').replace('<script src="./coi-serviceworker.js"></script>', '')
    .replace('https://unpkg.com/peerjs@1.5.5/dist/', './')
    .replace('debug: 2,', "debug: 2, host:'127.0.0.1', port:9288, config:{iceServers:[]},")
  res.writeHead(200, {
    'Content-Type': name.endsWith('.html') ? 'text/html' : name.endsWith('.wasm') ? 'application/wasm' : 'application/javascript',
    'Cross-Origin-Opener-Policy':'same-origin', 'Cross-Origin-Embedder-Policy':'require-corp'
  }).end(source)
})
server.listen(9289,'127.0.0.1')
const browsers = []
async function start(client) {
  const b = await chromium.launch()
  browsers.push(b)
  const p = await b.newPage()
  p.on('pageerror', e => console.error(e.message))
  p.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0,200)) })
  await p.goto('http://127.0.0.1:9289/' + (client ? '?noserver=true' : ''))
  await p.waitForFunction(() => !document.querySelector('#peerid').innerText.includes('assigned'))
  return p
}
try {
  const [a,b] = await Promise.all([start(true),start(false)])
  const ids = await Promise.all([a,b].map(p => p.innerText('#peerid')))
  for (const p of [a,b]) await p.fill('#otherpeers',ids.join(','))
  await a.setInputFiles('#file-input',resolve(model))
  await a.fill('#promptMessage','What is the capital of France? Give only the city name.')
  const startTime = performance.now()
  await a.click('#doPromptButton')
  let answer = '', logs = []
  do {
    await a.waitForTimeout(1000)
    answer = await a.innerText('#output')
    logs = await Promise.all([a,b].map(p=>p.innerText('#system-output')))
    console.error(logs[0].slice(-150),logs[1].slice(-120),answer.slice(-60))
  } while (!/Paris/i.test(answer) && !logs[0].includes('exited:') && performance.now()-startTime < 120000)
  const diagnostics = logs.map(log => log.split('\n').filter(l=>/model buffer|KV buffer|offloaded|error|failed|exited|handling requests|RPC server/i.test(l)).slice(-20))
  console.log(JSON.stringify({browser:browsers[0].version(),elapsedMs:performance.now()-startTime,answer,diagnostics},
    (_,v) => typeof v === 'string' ? ids.reduce((s,id)=>s.replaceAll(id,'<peer>'),v) : v, 2))
} finally {
  for (const b of browsers) await b.close()
  server.close()
  relay.emit('close')
  setTimeout(()=>process.exit(process.exitCode || 0),500).unref()
}
