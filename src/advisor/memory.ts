import { PlacementError, solve, type Device } from '../placement.ts'

/** One GGUF variant, including header in sharedBytes. One sequence, FP16 K/V. */
export interface ModelProfile {
  id: string
  bytes: number
  layers: number
  contextTokens: number
  sharedBytes: number
  blockBytes: readonly number[]
  routedExpertBytes: readonly number[]
  fullAttentionLayers: number
  fullAttentionInterval: number
  kvBytesPerToken: number
  recurrentBytesPerLayer: number
}

export function requireProfile(value: unknown, field: string): asserts value {
  if (!value) throw new PlacementError('Invalid ' + field)
}

export function count(
  n: number,
  field: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
) {
  requireProfile(Number.isSafeInteger(n) && n >= min && n <= max, field)
  return n
}

export function name(id: string) {
  requireProfile(typeof id === 'string' && id.trim().length, 'id')
  return id
}

/** Prefix sums make repeated contiguous placement estimates constant-time. */
export function estimator(
  m: ModelProfile,
  context: number,
  expertCacheBytes?: number,
) {
  requireProfile(m, 'model')
  name(m.id)
  const n = count(m.layers, 'layers', 1, 256)
  count(
    context,
    'allocated tokens',
    1,
    count(m.contextTokens, 'context limit', 1),
  )
  count(m.sharedBytes, 'shared bytes')
  count(m.fullAttentionInterval, 'attention interval', 1, n)
  count(m.fullAttentionLayers, 'attention layers', 1, n)
  requireProfile(
    Math.floor(n / m.fullAttentionInterval) === m.fullAttentionLayers,
    'attention layout',
  )
  count(m.kvBytesPerToken, 'KV per token', 1)
  const perLayer = count(
    m.kvBytesPerToken / m.fullAttentionLayers,
    'KV per layer',
    1,
  )
  count(
    m.recurrentBytesPerLayer,
    'recurrent state',
    n > m.fullAttentionLayers ? 1 : 0,
  )
  if (expertCacheBytes !== undefined) count(expertCacheBytes, 'expert cache')
  const blocks = [0],
    experts = [0]
  for (const list of [m.blockBytes, m.routedExpertBytes])
    requireProfile(Array.isArray(list) && list.length === n, 'block layout')
  for (let i = 0; i < n; i++) {
    blocks.push(blocks[i] + count(m.blockBytes[i], 'block bytes', 1))
    experts.push(
      experts[i] +
        count(m.routedExpertBytes[i], 'routed experts', 0, m.blockBytes[i]),
    )
  }
  requireProfile(
    count(m.bytes, 'file bytes', 1) === blocks[n] + m.sharedBytes,
    'file layout',
  )
  return (start: number, end: number) => {
    const full =
      Math.floor(end / m.fullAttentionInterval) -
      Math.floor(start / m.fullAttentionInterval)
    const kvBytes = context * full * perLayer
    const recurrentBytes = (end - start - full) * m.recurrentBytesPerLayer
    const weightBytes =
      blocks[end] - blocks[start] + (start ? 0 : m.sharedBytes)
    const expertBytes = experts[end] - experts[start]
    const pagedBytes = Math.max(
      0,
      expertBytes - (expertCacheBytes ?? expertBytes),
    )
    const bytes = count(
      weightBytes - pagedBytes + kvBytes + recurrentBytes,
      'resident bytes',
    )
    return {
      start,
      end,
      weightBytes,
      expertBytes,
      pagedBytes,
      kvBytes,
      recurrentBytes,
      bytes,
    }
  }
}

/** Estimated persistent storage in memory, excluding all temporary and runtime buffers. */
export function estimateProfile(
  model: ModelProfile,
  contextTokens: number,
  expertCacheBytes?: number,
) {
  return estimator(model, contextTokens, expertCacheBytes)(0, model.layers)
}

/** CPU scenario only. Coordinator retains shared tensors. Each peer has its own expert cache. */
export function planProfileRanges(
  model: ModelProfile,
  contextTokens: number,
  devices: readonly Device[],
  expertCacheBytes?: number,
) {
  const range = estimator(model, contextTokens, expertCacheBytes)
  const { ms, stages } = solve(
    devices,
    model.blockBytes,
    (a, b) => range(a, b).bytes,
  )
  return {
    kind: 'scenario' as const,
    modelId: model.id,
    contextTokens,
    msPerStep: ms,
    owners: stages.map(({ id, start, end, bytes }) => ({
      id,
      ...range(start, end),
      reservedTotalBytes: bytes,
    })),
  }
}
