import { Wllama } from '@wllama/wllama'
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url'
import { acquire, type Model } from './artifact'
export type Config = {
  model: Model
  cold: boolean
  file?: File
  threads: number
  ctx: number
  gpu: number
  runs: number
  budget: number
}
const now = () => performance.now()
const send = (event: object) => self.postMessage(event)

/** One dedicated worker per run group. Termination also cancels pending initialization. */
async function run(config: Config) {
  const { model, threads, ctx, gpu, runs } = config
  const start = now()
  const { file, source } = await acquire(model, {
    ...config,
    progress: (percent) => send({ percent }),
  })
  const readMs = now() - start
  send({ status: 'Initializing llama.cpp…' })
  let offload = 0,
    webgpu = false,
    diagnostic = ''
  const buffers: string[] = []
  const log = (...args: unknown[]) => {
    const line = args.join(' ')
    if (/error|failed|WebGPU.*buffer size/i.test(line))
      diagnostic = (diagnostic + ' ' + line).slice(-600)
    const buffer = line.match(
      /(?:CPU|RPC[0-9]+(?:\[.*?\])?|WebGPU[0-9]*)\s+(?:model|compute|KV|RS|output) buffer size\s*=\s*[0-9.]+ MiB/i,
    )
    if (buffer) buffers.push(buffer[0].replace(/\[.*?\]/, ''))
    const match = line.match(/offloaded (\d+)\//i)
    if (match) offload = Number(match[1])
    if (/webgpu.*model buffer size\s*=\s*[1-9]/i.test(line)) webgpu = true
  }
  const llm = new Wllama(
    { default: new URL(wasm, location.href).href },
    { logger: { log, debug: log, error: log, warn: log } },
  )
  llm.setCompat(null)
  try {
    const t = now()
    await llm.loadModel([file], {
      n_threads: threads,
      n_ctx: ctx,
      n_gpu_layers: gpu,
      n_parallel: 1,
      ...(ctx > 32768 ? { rpc_workers: 3, n_ctx_checkpoints: 0 } : {}),
      n_batch: 256,
      n_ubatch: 128,
      reasoning: false,
    })
    const initMs = now() - t
    const rpc = buffers.some((b) => b.startsWith('RPC'))
    const backend = rpc
      ? webgpu
        ? 'WebGPU buffers + RPC'
        : 'CPU · WASM + RPC'
      : gpu
        ? offload && webgpu
          ? 'WebGPU · ' + offload + ' layers'
          : buffers.some((b) => b.startsWith('CPU model')) && !offload
            ? 'CPU fallback'
            : 'GPU offload unverified'
        : 'CPU · WASM'
    const actualThreads = llm.getNumThreads()
    for (let i = 1; i <= runs; i++) {
      send({
        status:
          backend +
          ' · ' +
          actualThreads +
          ' threads · trial ' +
          i +
          ' / ' +
          runs,
        reset: true,
      })
      let firstMs: number | undefined,
        timings: unknown,
        visible = ''
      const begin = now()
      await llm.createChatCompletion({
        messages: [
          {
            role: 'user',
            content:
              'Geef één korte Nederlandse sessienotitie. Mira geeft de zilveren sleutel aan Noor. Correctie: aan Daan. De poort blijft dicht.',
          },
        ],
        chat_template_kwargs: { enable_thinking: false },
        temperature: 0,
        seed: 42,
        max_tokens: 64,
        stream: true,
        cache_prompt: false,
        onData(chunk) {
          const delta = chunk.choices[0]?.delta?.content
          if (delta) {
            firstMs ??= now() - begin
            visible += delta
            send({ text: visible, firstMs })
          }
          timings = chunk.timings ?? timings
        },
      })
      send({
        result: {
          trial: i,
          sha: model.sha,
          model: model.model,
          quant: model.quant,
          bytes: file.size,
          ctx,
          threads,
          actualThreads,
          gpu,
          backend,
          buffers,
          source,
          readMs,
          initMs,
          firstMs,
          totalMs: now() - begin,
          timings,
          status: visible
            ? gpu && !(webgpu && offload)
              ? 'PARTIAL'
              : 'PASS'
            : 'FAIL',
        },
      })
    }
  } catch (err) {
    throw Error(String(err) + diagnostic)
  } finally {
    await llm.exit()
  }
}
self.onmessage = ({ data }) =>
  run(data).then(
    () => send({ done: true }),
    (err) => send({ error: String(err) }),
  )
