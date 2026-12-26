import {chromium,firefox,webkit} from 'playwright'
import {createServer} from 'vite'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

// Tiny deterministic fixture, never hit a public model host in CI.
const bytes=Buffer.alloc(262145,42)
const sha=createHash('sha256').update(bytes).digest('hex')
const server=await createServer({server:{host:'127.0.0.1',port:5223},logLevel:'error'})
try{
 await server.listen()
 for(const engine of [chromium,firefox,webkit]){
  const browser=await engine.launchPersistentContext('',{headless:true})
  try{
   const page=await browser.newPage()
   let count=0
   await page.route('**/fixture',route=>{
    count++
    return route.fulfill({body:count===2?Buffer.alloc(bytes.length):bytes})
   })
   await page.goto(server.resolvedUrls.local[0]+'tests/cache.html')
   const result=await page.evaluate(async({sha,bytes})=>{
    const {acquire}=window
    const model={sha,bytes,url:'/fixture'}
    const open=async cold=>{
     const progress=[]
     const a=await acquire(model,{cold,progress:p=>progress.push(p)})
     if(a.file.size!==bytes||progress.at(-1)!==100)throw Error('wrong size or progress')
     return a.source
    }
    const first=await open(false)
    const cached=await open(false)
    let corrupt=false
    try{await open(true)}catch(e){corrupt=String(e).includes('SHA-256')}
    const after=await open(false)
    return {first,cached,corrupt,after}
   },{sha,bytes:bytes.length})
   assert.deepEqual(result,{first:'network',cached:'OPFS',corrupt:true,after:'OPFS'})
   assert.equal(count,2)
   console.log(JSON.stringify({status:'PASS',browser:engine.name(),version:await page.evaluate(()=>navigator.userAgent),count,...result}))
  }finally{await browser.close()}
 }
}finally{await server.close()}
