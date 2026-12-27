import models from '../../lab/catalog/models.json' with { type: 'json' }
import { count, estimator } from './memory.ts'

// Append-only protocol codes. The original Q4 wire format keeps code zero.
export const qwen36Quants = [
  'UD-Q4_K_M',
  'UD-IQ2_M',
  'UD-Q2_K_XL',
  'UD-Q3_K_M',
  'UD-Q5_K_M',
  'UD-Q6_K',
  'Q8_0',
] as const
export type Qwen36Quant = (typeof qwen36Quants)[number]
export function qwen36Profile(quant: string) {
  const code = qwen36Quants.findIndex((q) => q === quant)
  const model = models.find((m) => m.id === 'Qwen3.6-35B-A3B-' + quant)
  if (code < 0 || !model || model.files.length !== 1)
    throw Error('Invalid Qwen3.6 assignment or quantization')
  return { model, code }
}
export const qwen36 = qwen36Profile(qwen36Quants[0]).model

/** Persistent tensor budget for the disk-backed FP32 browser decoder.
 * The scheduler reserves transient buffers, tokenizer and browser separately.
 */
export function qwen36Memory(
  contextTokens: number,
  start: number,
  end: number,
  cacheBytes: number,
  quant: string = qwen36.quant,
) {
  count(contextTokens, 'Qwen3.6 context', 2, 131072)
  count(start, 'first layer', 0, 39)
  count(end, 'end layer', start + 1, 40)
  count(cacheBytes, 'expert cache', 0, 2 ** 31)
  const range = estimator(
    qwen36Profile(quant).model,
    contextTokens,
    0,
  )(start, end)
  const fixedBytes = range.bytes + range.kvBytes + contextTokens * 8
  return {
    fixedBytes,
    kvBytes: 2 * range.kvBytes,
    cacheBytes,
    ramBytes: fixedBytes + cacheBytes,
  }
}
