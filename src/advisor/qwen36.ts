import models from '../../lab/catalog/models.json' with { type: 'json' }
import { count, estimator } from './memory.ts'

export const qwen36 = models.find((m) => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')!

/** Persistent tensor budget for the disk-backed FP32 browser decoder.
 * The scheduler reserves transient buffers, tokenizer and browser separately.
 */
export function qwen36Memory(
  contextTokens: number,
  start: number,
  end: number,
  cacheBytes: number,
) {
  count(contextTokens, 'Qwen3.6 context', 2, 131072)
  count(start, 'first layer', 0, 39)
  count(end, 'end layer', start + 1, 40)
  count(cacheBytes, 'expert cache', 0, 2 ** 31)
  const range = estimator(qwen36, contextTokens, 0)(start, end)
  const fixedBytes = range.bytes + range.kvBytes + contextTokens * 8
  return {
    fixedBytes,
    kvBytes: 2 * range.kvBytes,
    cacheBytes,
    ramBytes: fixedBytes + cacheBytes,
  }
}
