import { allocate } from './model.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

let engine: Awaited<ReturnType<typeof allocate>>
let offset = 0
let digest = sha256.create()
self.onmessage = async ({ data }) => {
  try {
    let result: unknown
    if (data.plan) {
      engine = await allocate(data.plan)
    } else if (data.bytes) {
      engine.weights.set(data.bytes, offset)
      offset += data.bytes.length
      digest.update(data.bytes)
      if (data.sha) {
        if (bytesToHex(digest.digest()) !== data.sha) throw Error('integrity')
        digest = sha256.create()
      }
    } else if (data.finish) result = engine.finish(data.finish)
    else result = engine.apply(data.value, data.pos)
    self.postMessage({ result })
  } catch (e) {
    self.postMessage({
      error: e instanceof Error ? e.message : 'worker failed',
    })
  }
}
