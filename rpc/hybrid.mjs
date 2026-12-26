/** Compare the short Dutch transfer fixture across the hybrid RPC and solo placements. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const trials = ['alone', 'split'].map((mode) =>
  JSON.parse(
    readFileSync(
      new URL('./results/hybrid-' + mode + '.json', import.meta.url),
    ),
  ),
)
const [alone, split] = trials
assert.equal(alone.prompt, split.prompt)
assert.equal(alone.runtime, split.runtime)
assert.equal(alone.bytes, 2740937888)
assert.equal(split.bytes, alone.bytes)
assert.equal(split.final.bytes, split.serverStats.received)
assert.equal(split.final.received, split.serverStats.bytes)
assert.equal(split.final.error, null)
assert.equal(split.serverStats.error, null)
const text = (r) => r.map((chunk) => chunk.piece).join('')
const messages = alone.outputs.map(text)
assert.deepEqual(messages, split.outputs.map(text))
const summary = trials.map(({ mode, loadMs, loaded, outputs }) => ({
  mode,
  loadMs,
  loadBytes: (loaded.bytes ?? 0) + (loaded.received ?? 0),
  requests: outputs.map((r) => {
    const pieces = r.filter((x) => x.piece)
    const timing = r.findLast((x) => x.timings)?.timings
    return {
      text: text(r),
      firstTextMs: pieces[0]?.ms,
      responseMs: r.at(-1).ms,
      tokens: timing?.predicted_n,
      decodeTps: timing?.predicted_per_second,
      innerCallbackBytes: pieces
        .slice(1, -1)
        .map((chunk, i) =>
          mode === 'alone'
            ? 0
            : chunk.bytes +
              chunk.received -
              pieces[i].bytes -
              pieces[i].received,
        ),
    }
  }),
}))
console.log(JSON.stringify(summary, null, 2))
