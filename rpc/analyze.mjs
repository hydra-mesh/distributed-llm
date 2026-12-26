import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const dir = process.argv[2] ?? fileURLToPath(new URL('./results', import.meta.url))
const read = mode => JSON.parse(readFileSync(resolve(dir, mode + '.json')))
const reference = read('alone')
function quantile(values, q) {
  return values.toSorted((a,b) => a-b)[Math.ceil(q * values.length) - 1]
}
const pieces = r => r.map(x => x.piece)
const sum = (r, k) => (r.peers ?? [r]).reduce((s,p) => s + (p[k] ?? 0), 0)
function summarize(mode) {
  const x = read(mode)
  assert.equal(x.mode, mode)
  assert.equal(x.bytes, reference.bytes)
  assert.equal(x.runtime, reference.runtime)
  assert.equal(x.prompt, reference.prompt)
  assert.equal(x.outputs.length, reference.outputs.length)
  const decode = [], latency = [], payload = [], frames = []
  for (const [i, chunks] of x.outputs.entries()) {
    assert.deepEqual(pieces(chunks), pieces(reference.outputs[i]))
    const timing = chunks.at(-1).timings
    assert.equal(timing.predicted_n, 16)
    decode.push(timing.predicted_per_second)
    // The first callback already includes the next eval. Last two emit no more work.
    for (let j = 1; j < chunks.length - 2; j++) {
      const current = chunks[j], previous = chunks[j-1]
      const delta = k => sum(current,k) - sum(previous,k)
      latency.push(current.ms - previous.ms)
      payload.push(delta('bytes') + delta('received'))
      frames.push(delta('dataFrames') + delta('receivedFrames'))
    }
  }
  if (x.serverStats) {
    const servers = [x.serverStats].flat()
    for (const [i, peer] of (x.final.peers ?? [x.final]).entries()) {
      assert.equal(peer.error, null)
      assert.equal(peer.bytes, servers[i].received)
      assert.equal(peer.received, servers[i].bytes)
      assert.equal(Object.values(peer.commands).reduce((s,c)=>s+c.bytes,0), peer.bytes)
      assert.ok(peer.commands[10].count >= 1)
    }
  }
  return {
    mode, loadMs:x.loadMs, firstPieceMs:x.outputs.map(r => r[0].ms),
    responseMs:x.outputs.map(r => r.at(-1).ms), decodeTps:decode,
    medianDecode:quantile(decode,0.5), nSteps:latency.length,
    p50StepMs:quantile(latency,0.5), p95StepMs:quantile(latency,0.95),
    loadBytes:sum(x.loaded,'bytes') + sum(x.loaded,'received'),
    bytesPerStep:[...new Set(payload)], framesP50:quantile(frames,0.5), framesP95:quantile(frames,0.95)
  }
}
console.log(JSON.stringify(['alone','local','remote','split','trio'].map(summarize),null,2))
