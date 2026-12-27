import {
  count,
  estimator,
  requireProfile,
  type ModelProfile,
} from './memory.ts'

/** Resident two-owner scenarios, excluding runtime buffers. Only routed experts
 * move. The host chooses a plan and reserves both budgets before activation. */
export function hybridOptions(
  model: ModelProfile,
  contextTokens: number,
  split: number,
  budgets: readonly [number, number],
) {
  const range = estimator(model, contextTokens)
  requireProfile(
    model.id.startsWith('Qwen3.6-35B-A3B-') && model.layers === 40,
    'Qwen3.6 profile',
  )
  count(split, 'layer split', 1, model.layers - 1)
  requireProfile(
    Array.isArray(budgets) && budgets.length === 2,
    'two net budgets',
  )
  const a = count(budgets[0], 'first budget')
  const b = count(budgets[1], 'second budget')
  const first = range(0, split)
  const second = range(split, model.layers)
  const plans = []
  let movedBytes = 0
  for (let banks = 0; banks <= split; banks++) {
    if (banks)
      movedBytes += count(
        model.routedExpertBytes[split - banks],
        'expert bank',
        1,
      )
    const firstBytes = first.bytes - movedBytes
    const secondBytes = second.bytes + movedBytes
    if (firstBytes <= a && secondBytes <= b)
      plans.push({
        kind: 'scenario' as const,
        modelId: model.id,
        contextTokens,
        split,
        banks,
        movedBytes,
        firstBytes,
        secondBytes,
        requestsPerPosition: 1 + banks,
      })
  }
  return plans
}
