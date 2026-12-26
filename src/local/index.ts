import type { ModelArtifactHandle } from '../storage/types.ts'
import {
  check,
  LocalError,
  request,
  settings,
  type Command,
  type GenerateOptions,
  type LocalConfig,
  type LocalMetrics,
  type LocalModel,
  type LocalOptions,
  type Response,
  type Settings,
} from './options.ts'

export {
  LocalError,
  type Backend,
  type GenerateOptions,
  type KVPrecision,
  type LocalConfig,
  type LocalErrorCode,
  type LocalMetrics,
  type LocalModel,
  type LocalOptions,
} from './options.ts'

export interface LocalSession {
  readonly config: Readonly<LocalConfig>
  /** Last completed result. Cleared on the next accepted request. */
  readonly metrics?: Readonly<LocalMetrics>
  /** A single in-flight generation per session. A chunk may span several tokens. */
  generate(options: GenerateOptions): AsyncGenerator<string, void>
  /** Fence pending results, terminate the worker tree and release storage leases. */
  dispose(): Promise<void>
}

const cancelled = () => new LocalError('CANCELLED', 'Operation cancelled')
const closed = () => new LocalError('CLOSED', 'Session closed')
const timeout = () =>
  new LocalError('TIMEOUT', 'Worker timed out, reload and replay from memory')

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled()
}

/** Keep all verified handles alive through worker termination, even for multiple shards. */
async function acquire(
  model: LocalModel,
  leases: ModelArtifactHandle[],
  signal?: AbortSignal,
) {
  if (model instanceof Blob) return [model]
  if (Array.isArray(model)) return [...model] as Blob[]
  check(
    model &&
      typeof model === 'object' &&
      'storage' in model &&
      typeof model.storage?.open === 'function' &&
      Array.isArray(model.ids),
    'Expected a Blob, Blob array, or storage and ids',
  )
  const { storage, ids } = model
  check(
    Object.keys(model).every((k) => k === 'storage' || k === 'ids'),
    'Unknown model option',
  )
  check(
    ids.every((id) => typeof id === 'string' && id.length) &&
      new Set(ids).size === ids.length,
    'Expected unique, ordered artifact ids',
  )
  const files: Blob[] = []
  for (const id of [...ids]) {
    checkSignal(signal)
    const handle = await storage.open(id, { signal })
    leases.push(handle)
    files.push(await handle.blob())
  }
  return files
}

/** A fresh worker is the session identity. Generation ids fence delayed messages. */
function initialize(files: Blob[], s: Settings, signal?: AbortSignal) {
  return new Promise<{ worker: Worker; config: LocalConfig }>(
    (resolve, reject) => {
      let worker: Worker | undefined
      let settled = false
      const abort = () => fail(cancelled())
      const timer = setTimeout(() => fail(timeout()), s.timeoutMs)
      function cleanup() {
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      function fail(error: LocalError) {
        if (settled) return
        cleanup()
        worker?.terminate()
        reject(error)
      }
      signal?.addEventListener('abort', abort, { once: true })
      // Never start a late worker after cancellation during the asset request.
      void import('./runtime.js?worker&url')
        .then(({ default: asset }) => {
          if (settled) return
          // WebKit can fail to reuse the URL of an interrupted module worker.
          const url = new URL(asset, import.meta.url)
          url.searchParams.set('run', crypto.randomUUID())
          worker = new Worker(url, { type: 'module' })
          worker.onerror = worker.onmessageerror = () =>
            fail(new LocalError('LOAD', 'Worker startup failed'))
          worker.onmessage = ({ data }: MessageEvent<Response>) => {
            if (data.type === 'ready' && worker && !settled) {
              cleanup()
              resolve({ worker, config: data.config })
            }
            if (data.type === 'error')
              fail(new LocalError(data.code, data.message))
          }
          worker.postMessage({
            type: 'load',
            settings: s,
            files,
          } satisfies Command)
        })
        .catch(() =>
          fail(
            new LocalError(
              'LOAD',
              'Could not create or initialize module worker',
            ),
          ),
        )
    },
  )
}

function session(
  worker: Worker,
  config: LocalConfig,
  release: () => Promise<void>,
): LocalSession {
  let closing: Promise<void> | undefined
  let generation = 0
  let active: ((event: Response | LocalError) => void) | undefined
  let metrics: Readonly<LocalMetrics> | undefined
  function stop(reason: LocalError) {
    if (!closing) {
      worker.terminate()
      closing = release()
      // Failure can precede dispose(). Keep the original rejection observable there.
      void closing.catch(() => {})
      active?.(reason)
    }
    return closing
  }
  worker.onerror = worker.onmessageerror = () =>
    stop(new LocalError('RUNTIME', 'Worker failed'))
  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    if ('id' in data && data.id === generation && !closing) active?.(data)
  }

  async function* generate(
    options: GenerateOptions,
  ): AsyncGenerator<string, void> {
    if (closing) throw closed()
    if (active) throw new LocalError('BUSY', 'Finish the active stream first')
    const params = request(options, config.contextSize)
    const { signal } = options
    checkSignal(signal)
    const id = ++generation
    metrics = undefined
    let done = false
    let failure: LocalError | undefined
    let pending = ''
    let wake: (() => void) | undefined
    let cancelling = false
    let timer = setTimeout(() => stop(timeout()), config.timeoutMs)
    const post = (command: Command) => {
      try {
        worker.postMessage(command)
      } catch {
        void stop(new LocalError('RUNTIME', 'Worker channel closed'))
      }
    }
    const cancel = () => {
      if (done || cancelling || closing) return
      cancelling = true
      clearTimeout(timer)
      timer = setTimeout(() => stop(cancelled()), 3000)
      post({ type: 'cancel', id })
    }
    active = (event) => {
      if (event instanceof LocalError) failure = event
      else if (event.type === 'chunk') {
        if (!cancelling) pending += event.text
        wake?.()
        return
      } else if (event.type === 'done') metrics = Object.freeze(event.metrics)
      else if (event.type === 'error') {
        failure = new LocalError(event.code, event.message)
        if (event.code === 'RUNTIME') void stop(failure)
      }
      clearTimeout(timer)
      done = true
      wake?.()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      post({
        type: 'generate',
        id,
        request: params,
      } satisfies Command)
      while (true) {
        if (failure) throw failure
        checkSignal(signal)
        if (closing) throw closed()
        if (pending) {
          const chunk = pending
          pending = ''
          yield chunk
        } else if (done) return
        else
          await new Promise<void>((resolve) => {
            wake = resolve
          })
      }
    } finally {
      signal?.removeEventListener('abort', cancel)
      cancel()
      while (!done)
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      active = undefined
    }
  }

  Object.freeze(config.buffers)
  return {
    config: Object.freeze(config),
    get metrics() {
      return metrics
    },
    generate,
    dispose: () => stop(closed()),
  }
}

/** Start an independent local GGUF session. No model is downloaded or persisted. */
export async function loadLocal(options: LocalOptions): Promise<LocalSession> {
  const s = settings(options)
  const { signal, model } = options
  checkSignal(signal)
  const handles: ModelArtifactHandle[] = []
  const release = async () => {
    await Promise.all(handles.splice(0).map((h) => h.close()))
  }
  let worker: Worker | undefined
  try {
    const files = await acquire(model, handles, signal)
    check(
      files.length && files.every((f) => f instanceof Blob && f.size >= 24),
      'Expected nonempty GGUF files',
    )
    if (files.reduce((sum, f) => sum + f.size, 0) > s.maxModelBytes)
      throw new LocalError('BUDGET', 'Model files exceed maxModelBytes')
    if (
      s.threads > 1 &&
      (!globalThis.crossOriginIsolated ||
        typeof SharedArrayBuffer === 'undefined')
    )
      throw new LocalError(
        'BACKEND',
        'Multiple threads require cross-origin isolation and SharedArrayBuffer',
      )
    if (s.workers && !('Suspending' in WebAssembly))
      throw new LocalError('BACKEND', 'Extra workers require JSPI')
    for (const file of files) {
      checkSignal(signal)
      if (
        (await file
          .slice(0, 4)
          .text()
          .catch(() => undefined)) !== 'GGUF'
      )
        throw new LocalError('LOAD', 'Expected GGUF header')
    }
    checkSignal(signal)
    if (typeof Worker === 'undefined')
      throw new LocalError('BACKEND', 'Dedicated module workers required')
    const result = await initialize(files, s, signal)
    worker = result.worker
    checkSignal(signal)
    return session(worker, result.config, release)
  } catch (error) {
    worker?.terminate()
    await release()
    checkSignal(signal)
    throw error
  }
}
