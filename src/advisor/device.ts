import { count, name, requireProfile } from './memory.ts'

/** Net resources granted to the LLM after other workloads and safety reserves. */
export interface AdvisorDevice {
  id: string
  ramBytes: number
  /** Per runtime, as configured by loadLocal. */
  threads: number
  /** Optional cap across all local CPU pools including RPC workers. */
  poolThreads?: number
  /** Needed for local WebGPU or extra CPU RPC workers. */
  jspi?: boolean
  gpu?: { bytes: number; unified: boolean }
}

type Probe<T> =
  | { status: 'unavailable' }
  | { status: 'measured' | 'reported' | 'estimated'; value: T }

/** Structural subset of device-profiler's detectDevice() or profile.capabilities. */
export interface AdvisorCapabilities {
  workerApi: boolean
  crossOriginIsolated: boolean
  wasm: { available: boolean; simd: boolean; threads: boolean }
  logicalProcessors: Probe<number>
  webgpu: Probe<{
    acceleration: 'software' | 'unknown'
    fallback: boolean | null
    shaderF16: boolean
  }>
}

export function checkDevice(d: AdvisorDevice) {
  name(d?.id)
  count(d.ramBytes, 'RAM')
  count(d.threads, 'threads')
  if (d.poolThreads !== undefined) count(d.poolThreads, 'pool threads')
  requireProfile(d.jspi === undefined || typeof d.jspi === 'boolean', 'JSPI')
  if (d.gpu !== undefined) {
    requireProfile(typeof d.gpu?.unified === 'boolean', 'GPU memory type')
    count(d.gpu.bytes, 'GPU budget')
  }
}

/** Cap explicitly granted budgets. Neither a RAM hint nor a WebGPU buffer limit is free memory. */
export function advisorDevice(
  grant: AdvisorDevice,
  capabilities: AdvisorCapabilities,
): AdvisorDevice {
  checkDevice(grant)
  const c = capabilities
  requireProfile(c?.wasm && c.logicalProcessors && c.webgpu, 'capabilities')
  const available =
    c.workerApi === true && c.wasm.available === true && c.wasm.simd === true
  const logical =
    c.logicalProcessors.status === 'unavailable'
      ? 1
      : count(c.logicalProcessors.value, 'logical processors', 1)
  const parallel = c.crossOriginIsolated === true && c.wasm.threads === true
  const adapter = c.webgpu.status === 'unavailable' ? undefined : c.webgpu.value
  const gpu =
    available &&
    grant.gpu &&
    grant.jspi === true &&
    adapter?.acceleration === 'unknown' &&
    adapter.shaderF16 === true &&
    adapter.fallback !== true
  return {
    id: grant.id,
    ramBytes: grant.ramBytes,
    jspi: grant.jspi === true,
    ...(grant.poolThreads !== undefined
      ? { poolThreads: grant.poolThreads }
      : {}),
    threads: available ? Math.min(grant.threads, parallel ? logical : 1) : 0,
    ...(gpu ? { gpu: { ...grant.gpu! } } : {}),
  }
}
