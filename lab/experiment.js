import { Wllama } from '/engine.js'
const now = () => performance.now()
let llm, logs
const record = (...args) => {
  const line = args.join(' ')
  if (
    /buffer size|kv cache|offloaded|n_ctx |wasm memory|model size|AVX|failed|error|warn/i.test(line)
  )
    logs.push(line.trim())
}
/** Load a pinned File via a local WASM worker and keep selected buffer diagnostics. */
export async function load(params) {
  logs = []
  llm = new Wllama(
    { default: '/engine.wasm' },
    {
      logger: Object.fromEntries(['log', 'debug', 'info', 'warn', 'error'].map((k) => [k, record])),
    },
  )
  llm.setCompat(null)
  const t = now()
  try {
    await llm.loadModel([...document.querySelector('input').files], params)
    return {
      loadMs: now() - t,
      templateChars: llm.getChatTemplate()?.length,
      threads: llm.getNumThreads(),
      mt: llm.isMultithread(),
      llama: Wllama.getLibllamaVersion(),
      isolated: crossOriginIsolated,
      jspi: !!WebAssembly.Suspending,
      logs,
    }
  } catch (e) {
    throw Error(e + ' ' + logs.slice(-8).join(' '))
  }
}
/** Measure a greedy request and, on screen runs, observe post-decode progress. */
export async function chat({ prompt, limit = 16, cancel = false, cache = false, screen = false }) {
  const ctrl = new AbortController()
  let stopReason
  const stop = (reason) => {
    if (ctrl.signal.aborted) return
    stopReason = reason
    abortAt = now()
    ctrl.abort()
  }
  const cap = screen
    ? setTimeout(() => stop('180s prefill screen budget exhausted'), 180000)
    : undefined
  let text = '',
    firstMs,
    timings,
    reason,
    abortAt
  const t = now()
  try {
    await llm.createChatCompletion({
      messages: [{ role: 'user', content: prompt }],
      ...(llm.getChatTemplate()?.includes('enable_thinking')
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
      ...(screen ? { return_progress: true } : {}),
      stream: true,
      max_tokens: limit,
      temperature: 0,
      cache_prompt: cache,
      abortSignal: ctrl.signal,
      onData(chunk) {
        const progress = chunk.prompt_progress
        if (screen && progress) {
          const elapsedMs = now() - t
          const interval = progress.total >= 120000 ? progress.time_ms || elapsedMs : elapsedMs
          const tps = (1000 * progress.processed) / interval
          window.recordProgress({ ...progress, elapsedMs, tps })
          if (progress.processed >= 512 && tps < 120000 / (5 * 3600))
            stop('Below five-hour throughput target')
        }
        const c = chunk.choices?.[0]
        if (c?.delta?.content) {
          firstMs ??= now() - t
          text += c.delta.content
          if (cancel && !ctrl.signal.aborted) {
            abortAt = now()
            ctrl.abort()
          }
        }
        reason = c?.finish_reason ?? reason
        timings = chunk.timings ?? timings
      },
    })
  } catch (e) {
    if (!ctrl.signal.aborted) throw e
    reason = String(e)
  }
  clearTimeout(cap)
  return {
    text,
    stopReason,
    firstMs,
    totalMs: now() - t,
    timings,
    reason,
    cancelMs: abortAt ? now() - abortAt : undefined,
  }
}
export const unload = () => llm.exit()

/** Instrument the top-level wllama module worker in memory experiments only. */
export function observe(capMiB) {
  const create = URL.createObjectURL.bind(URL)
  URL.createObjectURL = (blob) => {
    if (blob.type !== 'text/javascript') return create(blob)
    const cap = capMiB
      ? `WebAssembly.Memory = class extends WebAssembly.Memory {
      constructor(d){super({...d,maximum: Math.min(d.maximum, ${capMiB}*16)})}
    };\n`
      : ''
    return create(
      new Blob([cap, blob, '\n;globalThis.capacity=()=>Module.wasmMemory.buffer.byteLength'], {
        type: blob.type,
      }),
    )
  }
}

/** Start real CPU mixing and optionally one Whisper job on independent synthetic speech. */
export async function compete(asr, budgetMs) {
  const { createSpeechFusion } = await import('/fusion/index.js')
  const mix = createSpeechFusion({ output: 'mixed' })
  const rates = [16000, 48000, 48000, 16000]
  rates.forEach((rate, i) => mix.addSource(String(i), rate))
  const frames = rates.map((rate, i) =>
    Float32Array.from(
      { length: rate / 50 },
      (_, j) => 0.05 * Math.sin((2 * Math.PI * (i + 1) * 200 * j) / rate),
    ),
  )
  let seq = 0,
    recognizer,
    pcm
  if (asr) {
    const { initWhisper } = await import('/cpp/index.js')
    recognizer = await initWhisper({
      filePath: location.origin + '/whisper.bin',
      useGpu: false,
      maxModelBytes: 600000000,
    })
    pcm = new Float32Array(await (await fetch('/speech.pcm')).arrayBuffer())
  }
  let prev = now()
  const gaps = []
  const timer = setInterval(() => {
    gaps.push(now() - prev)
    prev = now()
    frames.forEach((pcm, i) => mix.pushFrame({ id: String(i), seq, time: 20 * seq, pcm }))
    mix.pull(20 * seq + 180)
    seq++
  }, 20)
  const start = now()
  const work = async () => {
    if (!recognizer) return
    const { result } = await recognizer.transcribeData(pcm, {
      language: 'en',
      maxThreads: 2,
      temperature: 0,
      temperatureInc: 0,
      bestOf: 1,
      beamSize: 1,
    }).promise
    return { result, ms: now() - start, audioSec: pcm.length / 16000 }
  }
  const task = budgetMs
    ? Promise.race([
        work(),
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ status: 'PARTIAL', audioSec: pcm.length / 16000, ms: now() - start }),
            budgetMs,
          ),
        ),
      ])
    : work()
  window.finish = async () => {
    const elapsedMs = now() - start
    clearInterval(timer)
    mix.stop()
    gaps.sort((a, b) => a - b)
    return {
      elapsedMs,
      frames: seq,
      p95GapMs: gaps[Math.ceil(0.95 * seq) - 1],
      maxGapMs: gaps.at(-1),
      over40: gaps.filter((g) => g > 40).length,
      asr: await task,
    }
  }
}

/** Force a known number of filler tokens between the target and the questions. */
export async function recallCases(sizes) {
  const block = ' We wandelen verder. De regen valt. De bomen wuiven in de wind. Niemand zegt iets.'
  const ids = await llm.tokenize(block.repeat(Math.ceil(Math.max(...sizes) / 16)))
  if (ids.length < Math.max(...sizes)) throw Error('Insufficient filler tokens')
  const cases = []
  for (const n of sizes) {
    const story = 'De geheime code is VELD-73.' + (await llm.detokenize(ids.slice(0, n)))
    for (const [i, question] of [
      'Wat is de geheime code?',
      'Geef enkel de geheime code.',
    ].entries()) {
      cases.push({ id: 'recall-' + n + '-' + i, prompt: story + ' ' + question, cache: true })
    }
  }
  return cases
}

/** Count transcript content alone, excluding wrappers and role markers. */
export async function count(text) {
  return (await llm.tokenize(text, { parseSpecial: false, addSpecial: false })).length
}
