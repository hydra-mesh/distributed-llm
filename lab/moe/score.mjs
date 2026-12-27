import { scoreResponses } from '../dutch/score.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import weights from './weights.json' with { type: 'json' }
import reviews from './reviews.json' with { type: 'json' }

export function assess(path) {
  const rows = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const a = JSON.parse(line)
      assert.equal(a.sha256, weights.sha256)
      assert.ok(a.mmap && a.contextSize === 512)
      return {
        type: 'synthetic',
        id: a.id,
        task: a.task,
        answer: a.synthetic,
        metrics: {
          totalMs: a.elapsedMs,
          promptTokens: a.input.length,
          generatedTokens: a.output.length,
          cachedTokens: 0,
        },
      }
    })
  return scoreResponses(rows, '35b', false, reviews)
}
if (import.meta.main)
  for (const path of process.argv.slice(2))
    console.log(JSON.stringify(assess(path)))
