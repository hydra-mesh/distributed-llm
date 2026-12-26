/** Measured costs in execution order. Each participant owns at most one range. */
export type Device = Readonly<{
  id: string
  budget: number
  reserve: number
  msPerLayer: number
  boundaryMs: number
}>
export type Stage = { id: string; start: number; end: number; bytes: number }
export class PlacementError extends Error {}
function check(ok: boolean, field: string): asserts ok {
  if (!ok) throw new PlacementError('Invalid ' + field)
}
const natural = (x: number) => Number.isSafeInteger(x) && x >= 0

/** Minimize estimated serial latency over an ordered subset, allowing devices to sit out. */
export function plan(devices: readonly Device[], layers: readonly number[]) {
  return solve(devices, layers)
}

/** A range estimator enables exact page rounding and requires the first device to own layer zero. */
export function solve(
  devices: readonly Device[],
  layers: readonly number[],
  estimate?: (start: number, end: number) => number,
) {
  check(
    Array.isArray(devices) && devices.length > 0 && devices.length <= 32,
    'devices',
  )
  check(
    Array.isArray(layers) && layers.length > 0 && layers.length <= 256,
    'layers',
  )
  const ids = new Set<string>()
  const prefix = [0]
  for (const b of layers) {
    check(natural(b), 'layer bytes')
    const n = prefix.at(-1)! + b
    check(natural(b) && b > 0 && natural(n), 'layer bytes')
    prefix.push(n)
  }
  type Path = { ms: number; stages: Stage[] }
  const best = new Map<number, Path>([[0, { ms: 0, stages: [] }]])
  for (const d of devices) {
    check(
      typeof d?.id === 'string' && !!d.id.trim() && !ids.has(d.id),
      'device id',
    )
    ids.add(d.id)
    check(natural(d.budget) && natural(d.reserve), 'memory')
    check(
      Number.isFinite(d.msPerLayer) &&
        d.msPerLayer > 0 &&
        Number.isFinite(d.boundaryMs) &&
        d.boundaryMs >= 0,
      'timing',
    )
    for (const [start, p] of [...best]) {
      for (let end = start + 1; end <= layers.length; end++) {
        const bytes =
          (estimate ? estimate(start, end) : prefix[end] - prefix[start]) +
          d.reserve
        if (!natural(bytes)) throw new PlacementError('Invalid range estimate')
        if (bytes > d.budget) break
        const ms =
          p.ms + (end - start) * d.msPerLayer + (start ? d.boundaryMs : 0)
        if (ms < (best.get(end)?.ms ?? Infinity))
          best.set(end, {
            ms,
            stages: [...p.stages, { id: d.id, start, end, bytes }],
          })
      }
    }
    if (estimate) best.delete(0)
  }
  const result = best.get(layers.length)
  if (!result)
    throw new PlacementError('Insufficient memory for requested placement')
  return result
}

/** Fence callbacks during handover. The committed cursor survives replacement. */
export class Cursor {
  #epoch = 0
  #next = 0
  #state: 'idle' | 'running' | 'paused' | 'closed' = 'idle'
  get snapshot() {
    return { epoch: this.#epoch, next: this.#next, state: this.#state }
  }
  replace() {
    check(this.#state !== 'closed', 'closed cursor')
    this.#state = 'running'
    return ++this.#epoch
  }
  pause() {
    check(this.#state === 'running', 'pause')
    this.#state = 'paused'
  }
  resume() {
    check(this.#state === 'paused', 'resume')
    this.#state = 'running'
  }
  accept(epoch: number, offset: number) {
    if (
      this.#state !== 'running' ||
      epoch !== this.#epoch ||
      offset !== this.#next
    )
      return false
    this.#next++
    return true
  }
  cancel() {
    this.#state = 'closed'
  }
}
