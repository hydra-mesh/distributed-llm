import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const [model, tokenizer] = process.argv.slice(2).map((p) => readFileSync(p))
if (
  sha(model) !==
    'b0a507e7ad0f626624f17112325e66691f9076d622e1d3274d103d00299f2696' ||
  sha(tokenizer) !==
    '037cb335abb25d1fa9e8ecae30ed2a3a8ace9302862ebcdc05d51a6bbb10c312'
) {
  throw Error(
    'Expected karpathy/tinyllamas stories260K checkpoint and tok512 tokenizer',
  )
}

// Repack the checkpoint's tensor-major layout into whole layers.
let offset = 28
function take(n) {
  const part = model.subarray(offset, offset + n * 4)
  offset += n * 4
  return part
}
const hashes = {}
function asset(name, bytes) {
  hashes[name] = sha(bytes)
  writeFileSync(new URL('./weights/' + name + '.bin', import.meta.url), bytes)
}
const embeddings = take(512 * 64)
const layers = Array.from({ length: 5 }, () => [])
for (const n of [64, 4096, 2048, 2048, 4096, 64, 11008, 11008, 11008]) {
  for (const layer of layers) layer.push(take(n))
}
layers.forEach((parts, i) => asset(i, Buffer.concat(parts)))
asset('head', Buffer.concat([embeddings, take(64)]))
asset('tok', tokenizer)
writeFileSync(
  new URL('./hashes.ts', import.meta.url),
  'export const hashes: Record<string,string> = ' +
    JSON.stringify(hashes, null, 2) +
    '\n',
)
