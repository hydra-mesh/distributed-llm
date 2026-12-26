import type { ModelStorage } from '../storage/types.ts'

export type Backend = 'auto' | 'cpu' | 'webgpu'
export type KVPrecision = 'f16' | 'q8_0' | 'q4_0'
export type LocalModel =
  Blob | readonly Blob[] | { storage: ModelStorage; ids: readonly string[] }

export interface LocalOptions {
  model: LocalModel
  backend?: Backend
  threads?: number
  /** Extra CPU RPC workers, each with a separate WASM heap. */
  workers?: number
  gpuLayers?: number
  contextSize?: number
  batchSize?: number
  microBatchSize?: number
  kv?: KVPrecision
  /** Admission limit for the sum of input file sizes, excluding runtime memory. */
  maxModelBytes?: number
  /** Watchdog for each load or generation after storage access. */
  timeoutMs?: number
  signal?: AbortSignal
}

export interface GenerateOptions {
  /** Complete authoritative user message, including any prefix to reuse. */
  prompt: string
  temperature?: number
  seed?: number
  maxTokens?: number
  cache?: boolean
  signal?: AbortSignal
}

export type Settings = Required<Omit<LocalOptions, 'model' | 'signal'>>
export type Request = Required<Omit<GenerateOptions, 'signal'>>

export interface LocalConfig extends Settings {
  backend: 'cpu' | 'webgpu'
  requestedBackend: Backend
  fallback?: string
  buffers: readonly string[]
  initMs: number
  modelBytes: number
  architecture: string
  layers: number
  trainingContext: number
  runtime: string
}

export interface LocalMetrics {
  firstMs?: number
  totalMs: number
  /** Includes cached tokens. */
  promptTokens: number
  cachedTokens: number
  generatedTokens: number
  prefillPerSecond: number
  decodePerSecond: number
}

export type LocalErrorCode =
  | 'INVALID'
  | 'BACKEND'
  | 'BUDGET'
  | 'LOAD'
  | 'CANCELLED'
  | 'BUSY'
  | 'CLOSED'
  | 'CONTEXT'
  | 'RUNTIME'
  | 'TIMEOUT'

/** Failures never include prompt data. Storage providers propagate their own typed errors. */
export class LocalError extends Error {
  readonly code: LocalErrorCode
  constructor(code: LocalErrorCode, message: string) {
    super(message)
    this.name = 'LocalError'
    this.code = code
  }
}

/** Enforce the JavaScript boundary as well as the declared TS interface. */
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new LocalError('INVALID', message)
}

function fields(options: object, names: string[]) {
  check(
    options && typeof options === 'object' && !Array.isArray(options),
    'Expected options object',
  )
  for (const k of Object.keys(options))
    check(names.includes(k), 'Unknown option ' + k)
  if ('signal' in options && options.signal !== undefined)
    check(options.signal instanceof AbortSignal, 'Expected AbortSignal')
}

function integer(name: string, value: number, min: number, max: number) {
  check(
    Number.isSafeInteger(value) && value >= min && value <= max,
    name + ' must be an integer in [' + min + ', ' + max + ']',
  )
  return value
}

/** Resolve defaults without allocating a worker or reading model data. */
export function settings(options: LocalOptions): Settings {
  fields(options, [
    'model',
    'signal',
    'backend',
    'threads',
    'workers',
    'gpuLayers',
    'contextSize',
    'batchSize',
    'microBatchSize',
    'kv',
    'maxModelBytes',
    'timeoutMs',
  ])
  const {
    backend = 'cpu',
    threads = 1,
    workers = 0,
    contextSize = 2048,
    gpuLayers = backend === 'cpu' || workers ? 0 : 99999,
    kv = 'f16',
    maxModelBytes = Number.MAX_SAFE_INTEGER,
    timeoutMs = 300000,
  } = options
  check(['auto', 'cpu', 'webgpu'].includes(backend), 'Invalid backend')
  check(['f16', 'q8_0', 'q4_0'].includes(kv), 'Invalid kv precision')
  integer('threads', threads, 1, 64)
  integer('workers', workers, 0, 16)
  integer('gpuLayers', gpuLayers, 0, 99999)
  integer('contextSize', contextSize, 128, 262144)
  const { batchSize = Math.min(256, contextSize) } = options
  integer('batchSize', batchSize, 1, contextSize)
  const { microBatchSize = Math.min(128, batchSize) } = options
  integer('microBatchSize', microBatchSize, 1, batchSize)
  integer('maxModelBytes', maxModelBytes, 1, Number.MAX_SAFE_INTEGER)
  integer('timeoutMs', timeoutMs, 1, 2147483647)
  check(backend !== 'cpu' || !gpuLayers, 'CPU requires gpuLayers = 0')
  check(backend !== 'webgpu' || gpuLayers, 'WebGPU requires positive gpuLayers')
  check(
    !workers || (threads > 1 && !gpuLayers),
    'Extra workers require multiple CPU threads and zero gpuLayers',
  )
  return {
    backend,
    threads,
    workers,
    gpuLayers,
    contextSize,
    batchSize,
    microBatchSize,
    kv,
    maxModelBytes,
    timeoutMs,
  }
}

/** Validate and copy only cloneable generation parameters. */
export function request(
  options: GenerateOptions,
  contextSize: number,
): Request {
  fields(options, [
    'prompt',
    'signal',
    'cache',
    'maxTokens',
    'temperature',
    'seed',
  ])
  const {
    prompt,
    cache = true,
    maxTokens = 64,
    temperature = 0,
    seed = 42,
  } = options
  check(
    typeof prompt === 'string' && prompt.length > 0,
    'Expected nonempty prompt',
  )
  check(typeof cache === 'boolean', 'Invalid cache flag')
  check(
    Number.isFinite(temperature) && temperature >= 0 && temperature <= 10,
    'Invalid temperature',
  )
  integer('seed', seed, 0, 2147483647)
  integer('maxTokens', maxTokens, 1, contextSize - 1)
  if (prompt.length > contextSize * 256)
    throw new LocalError('CONTEXT', 'Prompt exceeds input size guard')
  return { prompt, cache, maxTokens, temperature, seed }
}

export type Command =
  | { type: 'load'; settings: Settings; files: Blob[] }
  | { type: 'generate'; id: number; request: Request }
  | { type: 'cancel'; id: number }
export type Response =
  | { type: 'ready'; config: LocalConfig }
  | { type: 'chunk'; text: string; id: number }
  | { type: 'done'; metrics: LocalMetrics; id: number }
  | { type: 'error'; code: LocalErrorCode; message: string; id: number }
