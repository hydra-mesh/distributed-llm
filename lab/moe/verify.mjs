import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import weights from './weights.json' with { type: 'json' }

export async function verify(expected = weights) {
  const file = resolve(process.env.MODEL ?? '../models/moe.gguf')
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part)
  if (hash.digest('hex') !== expected.sha256)
    throw Error('Incorrect 35B weights')
  return file
}
