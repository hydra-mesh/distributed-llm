# Restricted Qwen stages

**Experimental CPU path.** [Exact interfaces](index.ts) · [transport](transport.ts) · [working room](../../tests/qwen.mjs) · [scheduler](../README.md).

Only Qwen/Qwen2.5-0.5B-Instruct-GGUF, revision `9217f5db79a29953eb74d5343926648285ec7e67`, Q4_K_M, SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`. [Apache-2.0 model and template](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67). The GGUF header has a 32-byte alignment and ends at 5,947,744. A [generated manifest](manifest.ts) binds exact tensor names, offsets, row dimensions, GGML types, lengths and group digests. A different quantization or architecture requires a new audited manifest and compatible operators. Never use an untrusted manifest.

## Two owners

The application obtains consent, authenticates the connection and conveys the same session ID and approved ranges to both owners. Use a new random `newSessionId()` per session. Here `room` is the application's local peer-network Room on each device. A caller supplies the **exact token IDs** including the desired chat template. Generation is greedy. This API has no built-in text tokenizer. Use [local inference](../local/) for ordinary prompts.

On the helper, keep the service installed while the coordinator runs.

```ts
import { serveStage, peerNetwork } from '@hydra-mesh/distributed-llm/distributed'

const release = serveStage({
  source: file, start: 12, end: 24, context: 128, budgetBytes: 150 * 2**20,
  session, coordinator: coordinatorId, transport: peerNetwork(room)
})
// Call release() on leave, budget revocation or reassignment.
```

On the coordinator, run the synthetic counting fixture from [phase one](../../rpc/experiment.mjs).

```js
import { generateStages, peerNetwork } from '@hydra-mesh/distributed-llm/distributed'

const committed = []
const result = await generateStages({
  source: file, context: 128, budgetBytes: 400 * 2**20,
  session, generation: 1, signal, transport: peerNetwork(room),
  targets: [{peer: helperId, start: 12, end: 24}],
  prompt: [151644,872,198,2507,504,220,16,311,220,16,15,304,6364,13,151645,198,151644,77091,198],
  maxTokens: 16, onToken: id => committed.push(id)
})
console.log(result.metrics)
```

The first ID should be 8420. Omit transport and targets for a single worker with a larger budget. [Two workers](../../tests/qwen-workers.mjs) use `memoryNetwork()` in one page. No browser signalling library is needed for either case. Treat token IDs and activations as private. Keep them in memory. Any admitted participant can falsify activations or timing.

**Recovery.** Use an AbortController for cancellation. On `StageError` inspect `code`. Correct `configuration`, `budget` or `integrity` first. For `busy`, `protocol` or `unavailable`, stop the old service, re-evaluate capacity, install the replacement and rerun the same input with a higher generation and `replay: committed.slice()`. Keep the original maxTokens. Verify ownership and session on every callback in application state. Each replayed decision must match before the next ID is published. The `firstNewMs` metric includes initialization and replay through the first new decision. It stays null for a fully replayed sequence. A mismatch fails with `diverged`. No silent fallback or distributed KV migration. A lost acknowledgement can mean the peer already advanced. Never resend a step on that generation.

## Loading only selected weights

Every owner can use a File, a leased storage handle (open with `verify:false` to skip full-file verification here), or a [random-access source](../storage/types.ts). Hold the handle until inference or helper disposal. The loader makes consecutive reads of at most 1 MiB per tensor group and verifies its SHA-256 **before inference**. The backing store can map original offsets to individual shard files. No persistent local copy is required. Header and unrelated tensors need never be read. An incomplete or different group fails. This only proves the identity of the consumed spans.

For one streaming helper call `shareStageWeights(room, helperId, {start:16,end:24}, file)` on the owner and pass `remoteStageWeights(room, coordinatorId)` as the helper source. Call the returned unsubscribe function when done. Only share artifacts you are allowed to distribute. The separate `hydra-qwen-range-v1` service authorizes a single peer and a single interval, denies cross-group reads and limits parallelism to one request. It accepts two little-endian uint32s (offset and length) and replies with 1–131072 bytes. Fragments are sequential and use a ten-second request deadline. No automatic retries. Use file transfer plus explicit storage import for durable availability.

## Wire contract

The [independent transport](transport.ts) supplies one authenticated binary request/reply, abort propagation and peer departure. The optional adapter uses [peer-network f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e), at most 128 KiB per body. One listener per topic per room. Serial execution bounds queue depth and avoids reassembly for activations. One helper request per evaluated position, including prefill. Each helper returns to the coordinator.

On little-endian browser hosts `hydra-qwen-v1` has a 36-byte header with nine uint32s.

| Word | Meaning |
|---|---|
| 0 | Version 1 times 256 plus operation 1 load, 2 step or 3 release |
| 1–4 | 128-bit session ID represented locally by four decimal words joined by hyphens |
| 5 | Generation 1 to 4294967295, strictly increasing per service |
| 6 | Zero for load, consecutive position for step, one for release |
| 7 | 256 × start + exclusive end, bound to the approved helper |
| 8 | Context capacity, 1–32768 |

Control messages echo the header. Each step adds 896 finite FP32 values of absolute magnitude below 10⁷ in each direction and a little-endian float64 elapsed ms on return. **7,248 bytes** per step per helper, excluding transport overhead. The helper declines concurrent calls, expired generations, invalid positions and mismatched plans. Load timeout 60 s, step timeout 10 s at coordinator (override with `stepTimeoutMs` from 1 to 60000), idle expiry 90 s at helper, best-effort release 1 s. Browser suspension may delay timers. Close the service on app teardown even after a timeout.

## Why a separate adapter

wllama 4.1.0 [loads the complete model](https://github.com/ngxson/wllama/blob/4.1.0/src/wllama.ts) through a worker. Its private RPC startup creates ggml backends, not independently executable decoder intervals. File slicing alone leaves the original GGUF directory and graph dependencies unresolved. [Phase-one RPC](../../rpc/) retains full backend authority and sends tensors on initialization. A future llama.cpp hook would need a bounded per-layer tensor source, graph inputs and outputs for residual states, the architecture-specific position/cache contract and measured allocator ownership. Injecting only worker creation does not provide these.

Here the [SIMD kernel](../../scripts/kernel.ts) reads Q5_0, Q8_0, Q6_K and Q4_K rows directly. JS implements Qwen2 grouped attention (14 query heads, 2 KV heads), split-half RoPE, RMSNorm, residuals and SwiGLU. The coordinator keeps the separate token embedding and projection. FP32 KV costs 1024 bytes per layer per position. This narrow implementation tests selective initialization without exposing general backend operations. It is slower than optimized llama.cpp and has no GPU, MoE, recurrent or 20 GB model support.

Regenerate with `npm run kernel` and `python3 lab/manifest.py > src/distributed/manifest.ts` after `python3 lab/fetch.py q4`. See [qualification](../../PHASE2.md) for measurements.
