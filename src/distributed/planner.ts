import { solve, type Device } from '../placement.ts'
import { estimateStage } from './model.ts'

/** Coordinator first. A theoretical candidate reserves WASM, FP32 KV and each user-supplied margin. */
export function planStages(devices: readonly Device[], context: number) {
  const layers = estimateStage({ start: 0, end: 24 }, context).spans.map(
    (s) => s.bytes,
  )
  const { ms, stages } = solve(
    devices,
    layers,
    (start, end) => estimateStage({ start, end }, context, start === 0).bytes,
  )
  return {
    state: 'theoretical' as const,
    msPerStep: ms,
    stages,
    targets: stages
      .slice(1)
      .map(({ id, start, end }) => ({ peer: id, start, end })),
  }
}
