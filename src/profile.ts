import { PlacementError } from './placement.ts'

type Footprint = {
  architecture: string
  blockBytes: number[]
  nonBlockBytes: Record<string, number>
}

/** Estimate persistent f16 state for the two pinned GGUF families, excluding workspace. */
export function footprint(file: Footprint, tokens: number) {
  const hybrid = file?.architecture === 'qwen35'
  if (
    !file ||
    (!hybrid && file.architecture !== 'qwen2') ||
    !Array.isArray(file.blockBytes) ||
    file.blockBytes.length !== (hybrid ? 32 : 24)
  )
    throw new PlacementError('Unsupported layer layout')
  if (
    !Number.isSafeInteger(tokens) ||
    tokens < 1 ||
    tokens > (hybrid ? 262144 : 32768)
  )
    throw new PlacementError('Invalid context')
  if (
    !file.nonBlockBytes ||
    typeof file.nonBlockBytes !== 'object' ||
    Array.isArray(file.nonBlockBytes)
  )
    throw new PlacementError('Invalid non-block tensors')
  const shared = Object.values(file.nonBlockBytes)
  if (
    !shared.length ||
    [...shared, ...file.blockBytes].some(
      (n) => !Number.isSafeInteger(n) || n < 1 || n > 2 ** 32,
    )
  )
    throw new PlacementError('Invalid tensor span')
  // GGUF byte ranges and one live sequence. 24 recurrent layers hold 50.25 MiB.
  const state = file.blockBytes.map((_, i) =>
    hybrid ? ((i + 1) % 4 === 0 ? tokens * 4096 : 2195456) : tokens * 512,
  )
  return {
    shared: shared.reduce((a, b) => a + b),
    state,
    layers: file.blockBytes.map((bytes, i) => bytes + state[i]),
  }
}
