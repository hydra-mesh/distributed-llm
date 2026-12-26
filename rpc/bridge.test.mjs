import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bridge, parser} from './bridge.mjs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

test('stored outputs match the local reference, both ends agree on delivered bytes', () => {
  const script = fileURLToPath(new URL('./analyze.mjs',import.meta.url))
  const rows = JSON.parse(execFileSync(process.execPath,[script]))
  assert.deepEqual(rows.slice(2).map(row => row.bytesPerStep),[[615436],[10958],[21916]])
})

test('fragmented ggml headers and bodies, including empty payloads', () => {
  let seed = Number(process.env.RPC_SEED ?? 915)
  const random = n => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) % n)
  for (let trial = 0; trial < Number(process.env.RPC_CASES ?? 500); trial++) {
    const expected = {}, observed = {}, parse = parser(observed)
    const data = Buffer.concat(Array.from({length: 1 + random(30)}, () => {
      const cmd = random(25), size = random(256)
      const frame = Buffer.alloc(9 + size, 255)
      frame.writeUInt8(cmd)
      frame.writeBigUInt64LE(BigInt(size),1)
      const total = expected[cmd] ??= {count:0,bytes:0}
      total.count++
      total.bytes += frame.length
      return frame
    }))
    for (let pos = 0; pos < data.length;) {
      const end = pos + 1 + random(512)
      parse(data.subarray(pos,end))
      pos = end
    }
    assert.deepEqual(observed, expected, 'trial ' + trial)
  }
})

test('unknown peers are isolated, invalid frames poison the lease and wake waiters', async () => {
  let receive
  const room = {handleRequest: (_, handler) => { receive = handler; return () => {} }}
  const buf = new SharedArrayBuffer(64 + 2 ** 25)
  const h = new Int32Array(buf,0,16)
  const open = new Uint8Array(12)
  const view = new DataView(open.buffer)
  view.setUint32(0,1)
  view.setUint32(4,1)
  for (const data of [null, 1, '1', {}, new Uint8Array(11), new Uint8Array(131073), new Uint8Array(12), open]) {
    h.fill(0)
    const link = bridge(room,'Bob',buf,false,'b'.repeat(32))
    await assert.rejects(receive({peerId:'Eve',data:open}), /Unexpected peer/)
    assert.equal(h[7],0)
    h[6] = 1 // simulate server accept
    assert.equal(await receive({peerId:'Bob',data:open}),1)
    await assert.rejects(receive({peerId:'Bob',data}))
    assert.equal(h[7],1)
    assert.ok(link.stats.error)
    link.stop()
  }
})
