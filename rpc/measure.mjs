import {createServer} from 'vite'
import {createWsRelayServer} from '@trystero-p2p/ws-relay/server'
import {chromium} from 'playwright'
import {createReadStream, statSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {cpus} from 'node:os'
import {fileURLToPath} from 'node:url'

const [model, mode = 'remote', repeat = '3'] = process.argv.slice(2)
if (!['alone','local','remote','split','trio'].includes(mode) || !model || !/^[1-9]$/.test(repeat))
  throw Error('node rpc/measure.mjs <model.gguf> [alone|local|remote|split|trio] [1-9]')
const bytes = statSync(model).size
const hybrid=bytes===2740937888
if(hybrid){
 const h=createHash('sha256')
 for await(const part of createReadStream(model))h.update(part)
 if(h.digest('hex')!=='00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4')throw Error('Incorrect 4B digest')
 if(process.env.RECOVER==='1')throw Error('Recovery uses the Qwen2.5 reference')
}
const server = await createServer({
  root: fileURLToPath(new URL('.', import.meta.url)), configFile: false, logLevel: 'error',
  server: {host: '127.0.0.1', port: 5291, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'
  }},
  plugins: [{name:'gguf', configureServer(s) {
    s.middlewares.use('/model', (_req,res) => {
      res.setHeader('Content-Length', bytes)
      createReadStream(model).pipe(res)
    })
  }}]
})
const relay = createWsRelayServer({host:'127.0.0.1',port:0})
const instances = [], buffers = []
async function launch(name) {
  const b = await chromium.launch({executablePath: process.env.CHROMIUM || undefined})
  instances.push(b)
  const page = await b.newPage()
  page.on('console', m => {
    if (/buffer size|offloaded|KV self|RPC[0-9]/i.test(m.text())) buffers.push([name,m.text()])
    if (m.type() !== 'debug') console.error(name, m.text().slice(0,200))
  })
  page.on('pageerror', e => console.error(name,e))
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForFunction(() => window.lab)
  return page
}
let timer, monitor
try {
  await server.listen()
  await relay.ready
  timer = setTimeout(() => { for (const b of instances) void b.close() }, hybrid?480000:240000)
  const client = await launch('client')
  const servers = [], leases = []
  let targets = []
  if (['remote','split','trio'].includes(mode)) {
    for (let i=0; i<(mode === 'trio' ? 2 : 1); i++) {
      servers.push(await launch('server' + i))
      leases.push(randomBytes(16).toString('hex'))
    }
    const options = {roomId:'lab'+randomBytes(16).toString('hex'),secret:randomBytes(24).toString('hex'),signallingUrls:['ws://127.0.0.1:'+relay.address().port]}
    const pages = [client, ...servers]
    const [host,...ids] = await Promise.all(pages.map(p => p.evaluate(o => window.lab.connect(o), options)))
    targets = ids
    await Promise.all(servers.map((p,i) => p.evaluate(([peer,lease]) => window.lab.serve(peer, lease), [host,leases[i]])))
    monitor = setInterval(async () => console.error(await Promise.all(pages.map(p => p.evaluate(() => window.lab.status()).catch(()=>null)))),5000)
  }
  if(process.env.RECOVER==='1' && mode==='split'){
    clearInterval(monitor)
    const {recover}=await import('./recovery.mjs')
    const result=await recover(client,instances[1],[mode,targets,leases,1],server.resolvedUrls.local[0])
    console.log(JSON.stringify(result,null,2))
  }else{
  if(hybrid){
    await client.evaluate(()=>{const input=document.createElement('input'); input.type='file';document.body.append(input)})
    await client.setInputFiles('input',model)
  }
  const result = await client.evaluate(args => window.lab.run(...args,document.querySelector('input')?.files[0]), [mode,targets,leases,Number(repeat)])
  const metrics = await Promise.all(servers.map(p => p.evaluate(() => window.lab.status())))
  const serverStats = metrics.length > 1 ? metrics : metrics[0]
  console.log(JSON.stringify({mode,bytes,browser:instances[0].version(),cpu:cpus()[0].model,serverStats,buffers,...result},null,2))
  await client.evaluate(() => window.lab.close())
  await Promise.all(servers.map(p => p.evaluate(() => window.lab.close())))
  }
} finally {
  clearTimeout(timer)
  clearInterval(monitor)
  for (const b of instances) await b.close()
  await relay.close()
  await server.close()
}
