import {readFileSync} from 'node:fs'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import {Cursor} from '../src/placement.ts'

/** Terminate a remote owner after 4 text callbacks and replay on a fresh page.
 * The surviving supervisor owns only public test output and a committed cursor.
 */
export async function recover(client,helper,startArgs,base) {
 const reference=JSON.parse(readFileSync(new URL('./results/alone.json', import.meta.url))).outputs[0].map(x=>x.piece).filter(Boolean)
 const cursor=new Cursor(), lease=cursor.replace()
 const committed=[]
 const t=()=>performance.now()
 let killed,stale=0,settled,close
 let mark
 const failure=new Promise(resolve=>{mark=resolve})
 await client.exposeFunction('onPiece',piece=>{
  if(!piece)return
  if(killed){stale++;return}
  assert(cursor.accept(lease,committed.length))
  committed.push(piece)
  if(committed.length===4){
   cursor.pause()
   killed=t()
   close=helper.close()
   mark()
  }
 })
 const run=client.evaluate(args=>window.lab.run(...args),startArgs)
   .then(()=>{settled='completed'},()=>{settled='rejected'})
 await Promise.race([failure,run])
 assert(killed,'failed before 4 pieces')
 await close
 const closedMs=t()-killed
 const detect=await Promise.race([run.then(()=>settled),new Promise(resolve=>setTimeout(()=>resolve('watchdog'),Math.max(0,2000-closedMs)))])
 const detectMs=t()-killed
 const count=committed.length
 const browser=client.context().browser()
 await client.close()
 const next=cursor.replace()
 assert(!cursor.accept(lease,count))
 const fresh=await browser.newPage()
 await fresh.goto(base)
 await fresh.waitForFunction(()=>window.lab)
 let replayed=0,nextMs
 const combined=committed.slice()
 await fresh.exposeFunction('onPiece',piece=>{
  if(!piece)return
  if(replayed<count){
   assert.equal(piece,committed[replayed++])
  }else{
   nextMs??=t()-killed
   assert(cursor.accept(next,combined.length))
   combined.push(piece)
  }
 })
 const result=await fresh.evaluate(()=>window.lab.run('alone',[],[],1))
 const completeMs=t()-killed
 await fresh.evaluate(()=>window.lab.close())
 assert.deepEqual(combined,reference)
 assert.equal(cursor.snapshot.next,reference.length)
 assert(nextMs>0)
 return {status:'PASS',browser:browser.version(),scope:'same host, independent Chromium processes, split to local',closedMs,detect,detectMs,committed:count,replayed,stale,nextMs,completeMs,loadMs:result.loadMs,pieces:combined}
}
