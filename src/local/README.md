# Local GGUF inference

Use the [Vite example](../../examples/vite/) with a **trusted** GGUF. The application supplies a
file, a set of shards, or leased objects from [model storage](../storage/).
The local module imports no network provider. No weights, prompts, outputs or KV snapshots are persisted by this path.

```ts
import { loadLocal } from '@hydra-mesh/distributed-llm/local'

export async function summarize(file: File, output: HTMLElement, signal: AbortSignal) {
  const session = await loadLocal({ model: file, signal })
  try {
    for await (const chunk of session.generate({
      prompt: 'Wie heeft de sleutel? Mira geeft hem aan Noor. Correctie, aan Daan.',
      maxTokens: 32, signal,
    })) output.append(document.createTextNode(chunk))
    return session.metrics
  } finally {
    await session.dispose()
  }
}
```

Install via the [root instructions](../../README.md). Vite handles the lazy worker and
WASM URL. **For Vite dev** exclude `@hydra-mesh/distributed-llm` from dependency
prebundling to keep the worker URL intact.

```js
// vite.config.js
export default {
  optimizeDeps: { exclude: ['@hydra-mesh/distributed-llm'] },
  server: { headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
}
```

Use localhost or HTTPS. For threaded builds set those headers on the deployed
origin too. The browser must permit module workers, blob workers and WebAssembly.
Use matching local assets from **wllama 4.1.0** (llama.cpp `b13358-08c00f2`).
No external compat fallback. The package uses Vite URL imports in this adapter.
For a plain browser module, serve the prebuilt `lib/browser/` directory intact.
See [browser.html](../../examples/browser.html), copied to `lib/browser.html` by the build.

## Configuration

See [public types and validation](options.ts) and [LocalSession](index.ts).
Unknown fields fail with `INVALID`. The admitted session reports `config` including
the effective backend, fallback reason when applicable, threads, context, batch
sizes, GPU layer count, model architecture, training context and buffer logs.

| Load option | Default | Contract |
|---|---|---|
| `model` | required | Blob or File, ordered array, or `{ storage, ids: [id] }`. Use canonical split names for Files. Storage verifies each SHA-256 by default and holds shared leases until shutdown. |
| `backend` | `cpu` | `webgpu` requires JSPI, shader-f16, a usable adapter and observed WebGPU model allocation with offload. `auto` can retry the same model on CPU after an adapter or initialization failure. |
| `threads` | 1 | 1–64 per runtime. More than one needs cross-origin isolation and SharedArrayBuffer. |
| `workers` | 0 | 0–16 **extra** local CPU RPC instances. Requires JSPI, multiple threads and no GPU offload. Each adds another heap and thread pool. A distinct nonempty RPC model allocation must be observed for each. |
| `gpuLayers` | 0 for CPU or RPC, 99999 otherwise | 0 means CPU. Positive counts request partial or full offload, capped by the model. The observed count can include the output layer. |
| `contextSize` | 2048 | 128–262144 positions. Observe `trainingContext` and avoid extrapolation. Allocation alone says nothing about long-context quality. |
| `batchSize`, `microBatchSize` | 256, 128 | Positive integers, microbatch ≤ batch ≤ context. Defaults respect these caps. |
| `kv` | `f16` | K and V precision. `q8_0` and `q4_0` request flash attention and are model specific. Recurrent state is separate. |
| `maxModelBytes` | max safe integer | Admission limit on input file sizes only. Reserve additional RAM for state, workspace, heaps and browser overhead. |
| `timeoutMs` | 300000 | Worker startup and each generation have separate timers. Includes worker module resolution. Storage verification and external I/O have separate lifetimes. |
| `signal` | absent | Aborts this load. Supply a separate signal to each generation or reuse a still-live one. |

**Experimental q4_0 KV.** A cached repeat in Chromium diverged from the uncached
greedy answer even before cancellation. Use FP16 as the quality reference.
Set `cache: false` on every generation when comparing uncached requests.
See [the reproduction](../../tests/local.md#kv-precision).

## Streaming, context and recovery

A load owns one worker tree, one sequence and a volatile KV cache.
Call `generate({prompt})` with the **entire** current input as one user message.
Keep the authoritative transcript in application memory and append new text to it.
The model chat template wraps each request with thinking disabled where supported.
The runtime compares tokenized prefixes. It can reuse a prompt even when the tail changes.
No prompt history is implicitly concatenated. For isolation between users, dispose and reload.

Generation defaults are `temperature: 0`, `seed: 42`, `maxTokens: 64` and `cache: true`.
Temperature accepts 0–10, seeds 0–2147483647. `cache: false` asks the engine to
process the prompt afresh. Set a positive output allowance below the context size.
Automatic shifting is disabled. Overflow of the templated prompt, or an observed
prompt plus allowance exceeding context, rejects with `CONTEXT`. Decide explicitly
what to send next. A valid request can follow an overflow.

A stream starts on its first read. Finish it or break the loop before another request.
The worker keeps decoding while the reader is slow. Queued fragments can coalesce,
bounded by the requested generation length. Use `signal` to interrupt a pending read.
Returning from the iterator triggers cooperative cancellation. If cancellation
has no acknowledgment within three seconds the session shuts down. Browser suspension
can delay timers. Always await `dispose()` in a finally block.

| Error | Recovery |
|---|---|
| `INVALID`, `BUDGET`, `BACKEND`, `LOAD` | Check arguments, admission cap, isolation, compatible model and assets. GPU selection never authorizes switching models. |
| `BUSY`, `CONTEXT` | Finish the prior iterator or change the request. |
| `CANCELLED` | After ordinary cooperative cancellation a new request can reuse the same session. A forced shutdown requires reload. |
| `TIMEOUT`, `RUNTIME`, `CLOSED` | Dispose, reacquire the same model with suitable settings, replay the authoritative input, replace any provisional output. |
| Storage errors | Handle the provider's error, e.g. re-import a missing artifact. |

Worker identity and per-session generation counters fence delayed events.
There is no automatic replay or KV migration. A nested worker or GPU hang may only
surface at the watchdog deadline. Restart with CPU explicitly when necessary.
Disposal requests browser teardown and releases leases. It cannot guarantee immediate
physical memory reclamation.

**Measurements.** `config.initMs` is elapsed worker-side model initialization.
Buffers are selected rounded llama.cpp diagnostics in MiB. Distinct local RPC workers
can both log as RPC0 after address removal. Inspect `session.metrics` after the loop.
`promptTokens` includes `cachedTokens`, so subtract to find newly evaluated positions.
`generatedTokens` counts predicted tokens. These counts describe the request and do
not measure resident KV cells. `firstMs` measures first visible content and
`totalMs` reaches the timing callback, both inside the worker. Throughput fields are
engine rates in tokens/s. Measure UI latency separately.

See [qualification and reproduction](../../tests/local.md).
