import {chromium,firefox,webkit} from 'playwright'
import {preview} from 'vite'
import assert from 'node:assert/strict'
const server=process.env.URL?null:await preview({preview:{host:'127.0.0.1',port:4175}})
const url=process.env.URL??server.resolvedUrls.local[0]
try{
 for(const name of (process.env.BROWSERS??'chromium firefox webkit').split(' ')){
 const browser=await ({chromium,firefox,webkit})[name].launch()
 try{
 const page=await browser.newPage()
 page.on('pageerror',console.error)
 page.on('requestfailed',r=>console.log(r.url().slice(0,100),r.failure()))
 await page.goto(url)
 await page.waitForSelector('#start:enabled')
 console.log(name,browser.version(),await page.textContent('#device'))
 for(const width of [1280,375,320]){
  await page.setViewportSize({width,height:900})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  if(process.env.SHOTS)await page.screenshot({path:'/tmp/'+name+width+'.png',fullPage:true})
 }
 await page.fill('#budget','256')
 assert(await page.isDisabled('#start'))
 await page.fill('#budget','3072')
 await page.setInputFiles('#file',{name:'bad.gguf',mimeType:'application/octet-stream',buffer:Buffer.from('bad')})
 await page.click('#start')
 await page.waitForSelector('#stop:disabled',{timeout:15000})
 console.log(await page.textContent('#status'))
 assert.match(await page.textContent('#status'),/SHA-256/)
 await page.setInputFiles('#file',process.env.MODEL??[])
 if(process.env.GPU)await page.selectOption('#backend','8')
 else await page.selectOption('#backend','0')
 if(process.env.MODEL||process.env.DOWNLOAD){
 for(let trial=0;trial<Number(process.env.REPEAT??1);trial++){
 await page.click('#start')
 await page.waitForSelector('#stop:disabled',{timeout:240000})
 console.log(await page.textContent('#status'),await page.textContent('tbody'),await page.textContent('#output'))
 assert.match(await page.textContent('tbody'),/PASS|PARTIAL/)
 }
 await page.click('#start')
 await page.click('#stop')
 assert.match(await page.textContent('#status'),/Cancelled/)
 }
 }finally{await browser.close()}
 }
}finally{await server?.close()}
