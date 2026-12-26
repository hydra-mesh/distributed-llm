import { loadLocal, type LocalSession } from '../local/index.js'
import type { Model } from '../artifact'
import { acquire, type Monitor } from './artifacts'
import type { Trial } from './report'

export interface Batch {
  model: Model
  file?: File
  gpu: number
  threads: number
  budgetMiB: number
  ctx: number
  runs: number
  batchId: number
  suite: string
}

type Listener = Monitor & {
  text: (content: string, firstMs?: number) => void
  record: (row: Trial) => void
}

const now = () => performance.now()
const scene =
  'Geef één korte Nederlandse sessienotitie. Mira geeft de zilveren sleutel aan Noor. Correctie: aan Daan. De poort blijft dicht.'

/** Add a known repeated prefix. Report populated token counts from the engine. */
function prompt(batch: Batch) {
  return batch.suite === 'context'
    ? 'De groep wacht.' +
        ' Stilte.'.repeat(Math.floor((batch.ctx - 256) / 5)) +
        '\n' +
        scene
    : scene
}

/** Cancel a first response by stopping iteration, then release the whole session. */
async function interrupt(
  session: LocalSession,
  batch: Batch,
  monitor: Monitor,
) {
  try {
    monitor.status('Waiting for first output before interruption…')
    for await (const text of session.generate({
      prompt: prompt(batch),
      maxTokens: 64,
      signal: monitor.signal,
      temperature: 0,
      seed: 42,
      cache: false,
    })) {
      if (text) return now()
    }
    throw Error('No output before interruption')
  } finally {
    await session.dispose()
  }
}

/** Measure one generation. Terminate the optional synthetic workload on every exit. */
async function sample(session: LocalSession, batch: Batch, listener: Listener) {
  let audio: Trial['audio']
  let worker: Worker | undefined
  if (batch.suite === 'concurrent') {
    worker = new Worker(new URL('./audio.worker.ts', import.meta.url), {
      type: 'module',
    })
    audio = { frames: 0, worstGapMs: 0 }
    worker.onmessage = ({ data: { frames, worstGapMs } }) => {
      audio = { frames, worstGapMs }
    }
  }
  try {
    const start = now()
    let content = ''
    let firstMs: number | undefined
    listener.text('—')
    for await (const chunk of session.generate({
      prompt: prompt(batch),
      maxTokens: 64,
      temperature: 0,
      seed: 42,
      signal: listener.signal,
      cache: false,
    })) {
      if (!chunk) continue
      firstMs ??= now() - start
      listener.text((content += chunk), firstMs)
    }
    const metrics = session.metrics
    if (!metrics) throw Error('Missing generation measurements')
    if (audio?.frames === 0) throw Error('No concurrent audio frames observed')
    return { metrics, audio, firstMs, start }
  } finally {
    worker?.terminate()
  }
}

/** Initialize once per configuration. Release the session before its artifact. */
async function runConfiguration(batch: Batch, listener: Listener, pass = 1) {
  const { model, file, threads, gpu, ctx, runs, suite, batchId, budgetMiB } =
    batch
  const { status, signal } = listener
  const start = now()
  const artifact = await acquire(model, file, listener)
  const readMs = now() - start
  const workers = ctx > 32768 ? 3 : 0
  const load = () =>
    loadLocal({
      model: artifact.blob,
      signal,
      threads,
      workers,
      backend: gpu < 0 ? 'auto' : gpu ? 'webgpu' : 'cpu',
      ...(gpu > 0 ? { gpuLayers: gpu } : {}),
      contextSize: ctx,
      maxModelBytes: model.bytes,
    })
  try {
    status('Initializing llama.cpp…')
    const interruptedAt =
      suite === 'recovery'
        ? await interrupt(await load(), batch, listener)
        : undefined
    if (interruptedAt !== undefined)
      status('Rebuilding and replaying the scene…')
    const session = await load()
    try {
      const config = session.config
      for (let trial = 1; trial <= runs; trial++) {
        signal.throwIfAborted()
        status(
          config.backend +
            ' · ' +
            config.threads +
            ' threads · trial ' +
            trial +
            ' / ' +
            runs,
        )
        const { metrics, audio, firstMs, start } = await sample(
          session,
          batch,
          listener,
        )
        listener.record({
          batchId,
          trial,
          suite,
          pass,
          budgetMiB,
          threads,
          gpu,
          workers,
          model: model.model,
          sha: model.sha,
          bytes: model.bytes,
          quant: model.quant,
          backend: config.backend,
          gpuLayers: config.gpuLayers,
          actualThreads: config.threads,
          ctx: config.contextSize,
          buffers: config.buffers,
          initMs: config.initMs,
          source: artifact.source,
          readMs,
          firstMs,
          audio,
          replayFirstMs:
            trial === 1 && interruptedAt !== undefined && firstMs !== undefined
              ? start + firstMs - interruptedAt
              : undefined,
          totalMs: metrics.totalMs,
          timings: {
            prompt_n: metrics.promptTokens - metrics.cachedTokens,
            predicted_n: metrics.generatedTokens,
            predicted_per_second: metrics.decodePerSecond,
            prompt_per_second: metrics.prefillPerSecond,
            cache_n: metrics.cachedTokens,
          },
          status: firstMs === undefined ? 'FAIL' : 'PASS',
        })
      }
    } finally {
      await session.dispose()
    }
  } finally {
    await artifact.release()
  }
}

/** Keep comparison runs sequential so they share neither heaps nor KV. */
export async function run(batch: Batch, listener: Listener) {
  if (batch.suite === 'compare')
    await runConfiguration({ ...batch, gpu: 0 }, listener)
  if (batch.suite === 'cache') await runConfiguration(batch, listener)
  await runConfiguration(
    batch,
    listener,
    ['compare', 'cache'].includes(batch.suite) ? 2 : 1,
  )
}
