import { Wllama } from '@wllama/wllama'
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url'
import {
  LocalError,
  type Command,
  type LocalConfig,
  type LocalMetrics,
  type Response,
  type Settings,
  type Request,
} from './options.ts'

const send = (event: Response) => self.postMessage(event)
let engine: Wllama
let config: LocalConfig
let current: { id: number; controller: AbortController } | undefined

/** Gate WebGPU on a usable adapter, then independently verify allocation from llama.cpp. */
async function gpuReason() {
  if (!('Suspending' in WebAssembly)) return 'JSPI unavailable for WebGPU'
  const gpu = (
    navigator as Navigator & {
      gpu?: {
        requestAdapter(): Promise<{
          features: Set<string>
          info?: { isFallbackAdapter?: boolean }
          isFallbackAdapter?: boolean
        } | null>
      }
    }
  ).gpu
  const adapter = await gpu?.requestAdapter().catch(() => null)
  if (!adapter) return 'No WebGPU adapter'
  if (adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter)
    return 'Software adapter'
  if (!adapter.features.has('shader-f16')) return 'Adapter lacks shader-f16'
}

/** Retain allocation numbers only. Native logs can include user data. */
async function allocate(files: Blob[], s: Settings, gpuLayers: number) {
  let offloaded = 0
  let gpuBuffer = false
  let failure: string | undefined
  const buffers: string[] = []
  const rpc = new Set<string>()
  const log = (...args: unknown[]) => {
    const line = args.join(' ')
    const match = line.match(/offloaded (\d+)\//i)
    if (match) offloaded = Number(match[1])
    const buffer = line.match(
      /(?:CPU|RPC\d+(?:\[.*?\])?|WebGPU\d*)\s+(?:model|compute|KV|RS|output) buffer size\s*=\s*([0-9.]+) MiB/i,
    )
    if (buffer) {
      if (/^RPC\d+.*model/i.test(buffer[0]) && Number(buffer[1]) > 0)
        rpc.add(buffer[0].split(/\s/)[0])
      buffers.push(buffer[0].replace(/\[.*?\]/, ''))
      if (/^WebGPU\d*\s+model/i.test(buffer[0]) && Number(buffer[1]) > 0)
        gpuBuffer = true
    }
    const arch = line.match(/unknown model architecture[: ]+['"]?([\w.-]+)/i)
    if (arch) failure = 'Unsupported model architecture ' + arch[1]
    if (/bad_alloc|out of memory|failed to allocate/i.test(line))
      failure = 'Runtime allocation failed'
  }
  engine = new Wllama(
    { default: new URL(wasm, location.href).href },
    { logger: { debug: log, log, warn: log, error: log } },
  )
  engine.setCompat(null)
  try {
    await engine.loadModel(files, {
      n_threads: s.threads,
      n_ctx: s.contextSize,
      n_parallel: 1,
      n_batch: s.batchSize,
      n_ubatch: s.microBatchSize,
      n_gpu_layers: gpuLayers,
      rpc_workers: s.workers,
      n_ctx_checkpoints: 0,
      cache_type_k: s.kv,
      cache_type_v: s.kv,
      flash_attn: s.kv === 'f16' ? undefined : true,
      reasoning: false,
      ctx_shift: false,
    })
  } catch {
    throw new LocalError(
      'LOAD',
      failure ?? 'Could not load GGUF. Check model, WASM and memory capacity',
    )
  }
  if (gpuLayers && !(offloaded && gpuBuffer))
    throw new LocalError(
      'BACKEND',
      'WebGPU model buffers and offload could not be verified',
    )
  if (s.workers !== rpc.size)
    throw new LocalError(
      'BACKEND',
      'Could not verify requested CPU RPC workers',
    )
  const info = engine.getLoadedContextInfo()
  if (s.threads !== engine.getNumThreads())
    throw new LocalError('BACKEND', 'Requested thread count unavailable')
  return {
    ...s,
    backend: gpuLayers ? ('webgpu' as const) : ('cpu' as const),
    requestedBackend: s.backend,
    gpuLayers: gpuLayers ? offloaded : 0,
    buffers,
    contextSize: info.n_ctx,
    batchSize: info.n_batch,
    microBatchSize: info.n_ubatch,
    modelBytes: files.reduce((sum, f) => sum + f.size, 0),
    architecture: info.metadata['general.architecture'] ?? 'unknown',
    layers: info.n_layer,
    trainingContext: info.n_ctx_train,
    runtime: Wllama.getLibllamaVersion(),
  }
}

/** Automatic selection retries the same model on CPU. Never change quantization or files. */
async function load(files: Blob[], s: Settings): Promise<LocalConfig> {
  const start = performance.now()
  let fallback = s.gpuLayers ? await gpuReason() : undefined
  if (fallback && s.backend === 'webgpu')
    throw new LocalError('BACKEND', fallback)
  let result
  try {
    result = await allocate(files, s, fallback ? 0 : s.gpuLayers)
  } catch (e) {
    if (s.backend !== 'auto' || !s.gpuLayers || fallback) throw e
    fallback = 'WebGPU initialization failed'
    await engine?.exit()
    result = await allocate(files, s, 0)
  }
  return { ...result, fallback, initMs: performance.now() - start }
}

/** Count newly evaluated and reused positions separately. Never allow context shifting. */
async function run(id: number, req: Request, controller: AbortController) {
  const start = performance.now()
  let firstMs: number | undefined
  let metrics: LocalMetrics | undefined
  let overflow = false
  try {
    await engine.createChatCompletion({
      messages: [{ role: 'user', content: req.prompt }],
      chat_template_kwargs: { enable_thinking: false },
      temperature: req.temperature,
      seed: req.seed,
      max_tokens: req.maxTokens,
      cache_prompt: req.cache,
      return_progress: true,
      stream: true,
      abortSignal: controller.signal,
      onData(chunk) {
        if (controller.signal.aborted) return
        const progress = chunk.prompt_progress
        if (progress && progress.total + req.maxTokens > config.contextSize) {
          overflow = true
          controller.abort()
          return
        }
        const text = chunk.choices?.[0]?.delta?.content
        if (text) {
          firstMs ??= performance.now() - start
          send({ type: 'chunk', id, text })
        }
        const t = chunk.timings
        if (t)
          metrics = {
            firstMs,
            totalMs: performance.now() - start,
            promptTokens: t.prompt_n + t.cache_n,
            cachedTokens: t.cache_n,
            generatedTokens: t.predicted_n,
            prefillPerSecond: t.prompt_per_second || 0,
            decodePerSecond: t.predicted_per_second || 0,
          }
      },
    })
  } catch (error) {
    if (
      overflow ||
      /context|n_ctx|too long|too many tokens/i.test(String(error))
    )
      throw new LocalError(
        'CONTEXT',
        'Prompt and token allowance exceed context',
      )
    if (!controller.signal.aborted) throw error
  }
  if (overflow) throw new LocalError('CONTEXT', 'Insufficient context')
  if (controller.signal.aborted)
    throw new LocalError('CANCELLED', 'Generation cancelled')
  if (!metrics) throw new LocalError('RUNTIME', 'Missing completion statistics')
  send({ type: 'done', id, metrics })
}

self.onmessage = async ({ data }: MessageEvent<Command>) => {
  if (data.type === 'cancel') {
    if (current?.id === data.id) current.controller.abort()
    return
  }
  try {
    if (data.type === 'load') {
      config = await load(data.files, data.settings)
      send({ type: 'ready', config })
    } else {
      current = { id: data.id, controller: new AbortController() }
      await run(data.id, data.request, current.controller)
    }
  } catch (error) {
    const e =
      error instanceof LocalError
        ? error
        : new LocalError('RUNTIME', 'Runtime failure')
    send({
      type: 'error',
      id: data.type === 'load' ? 0 : data.id,
      code: e.code,
      message: e.message,
    })
  } finally {
    current = undefined
  }
}
