# Experimental boundary

**Working exports** are source imports for a Vite consumer, with Node 24 type stripping for the pure modules. No registry package or stable ABI. The public benchmark runs a new [engine worker](engine.ts) for each batch. The worker opens a GGUF, initializes wllama, emits incremental text and returns measurements. The UI releases it on completion, failure or cancel. The [stage implementation](../stage/pipeline.ts) has its own generation, serving and replay API. The [RPC bridge](../rpc/) is only for a trusted test harness.

## Minimal consumers

Run from the root with Node 24. Save the JavaScript as example.mjs. This example uses synthetic budgets. End indexes are exclusive.

```js
import {plan} from './src/placement.ts'
const a = {id:'a', budget:1024, reserve:128, msPerLayer:1, boundaryMs:2}
console.log(plan([a, {...a,id:'b'}], [512,512]).stages)
```

For TypeScript save as example.ts and run with Node 24. This uses the Q4 file spans and one 8K f16 sequence.

```ts
import {plan, Cursor, type Device} from './src/placement.ts'
import {footprint} from './src/profile.ts'
import files from './lab/layers.json' with {type:'json'}
const estimate = footprint(files.q4,8192)
const cpu: Device = {
  id:'owner', budget:2**31, reserve:estimate.shared + 900*2**20,
  msPerLayer:2, boundaryMs:0
}
const c = new Cursor()
console.log(plan([cpu],estimate.layers),c.accept(c.replace(),0))
```

In a Vite browser consumer, run an actual fixed synthetic prompt with `const {generate}=await import('./stage/pipeline.ts')`, then `await generate({workers:2,count:64,signal:new AbortController().signal})`. Serve over localhost or HTTPS. See [the working room consumer](../stage/app.ts) for joining and disposing. The tiny model and this numerical implementation are diagnostics only.

## Contract for workload-scheduler

* Call [device-profiler](https://github.com/hydra-mesh/device-profiler/tree/98e2b55d3d061a8869cdb7c9d129d14b8ea25dfb) detectDevice before admission. Its reported hardwareConcurrency, deviceMemory and storage estimates cannot prove capacity. Add actual model allocation success, measured layer speed, prefill/decode distributions, power/thermal trends, network estimates and confidence. Require opt-in. Exclude software adapters from physical GPU totals.
* Supply available budget in bytes **after** ASR, audio deadlines and user limits, then reserve space for shared tensors, copies, staging, heaps, runtime and safety margin. Use one physical cap for unified memory. For discrete VRAM enforce both host and adapter caps before calling plan. A device in this scalar planner represents a single independently feasible profile. Never represent the same RAM pool twice.
* [footprint](profile.ts) applies only to the pinned layouts in [layers.json](../lab/layers.json), one live sequence, f16 KV, f32 recurrent state, no checkpoints. It excludes padding and runtime overhead. Charge tied tensors at both ends if replicated. [plan](placement.ts) uses dynamic programming over prefix lengths and the supplied device order, minimizing serial compute plus incoming boundary cost. O(devices × layers²) transitions. Cost calibration and order selection are caller responsibilities. A direct A→B chain and a coordinator round trip need different boundary costs. A host-specific head, asymmetric links or per-layer compute variation require richer constraints. Plan is a proposal, never a successful allocation. The fixed diagnostic splits and ggml's fit logic do not consume these arbitrary ranges.
* Invalid profile, placement or lifecycle operations throw PlacementError. Infeasible placement also throws. Stage validation errors reject promises. Cursor.replace advances the generation without forgetting committed offsets. Pause at a committed boundary and drain work before resume. Cancel closes permanently. A stale, duplicate or out-of-order result returns false. Use a fresh cursor for a new session. Cursor alone cannot fence a device across page reloads. Bind it to a random session nonce, validated model digest, room generation and owner. Keep input replicated in RAM and acknowledge replicated offsets before evicting old chunks.
* Re-evaluate on joins, sleep, adapter loss, changing budgets or link tails. Abort an invalid lease immediately. A worker returning from sleep needs a fresh grant. Prefer the fastest eligible individual unless capacity or measured service deadlines require splitting. Switch healthy plans only if projected savings exceed initialization, transfer and replay at the expected remaining token count. Protect real-time audio first. Defer bulk distribution and rate-limit new note requests before exceeding backlog. Ask the application before truncating content or changing quality tiers.
* [Scenario trace](../tests/results/simulation.json) regenerated with `node tests/scenarios.mjs` uses real tensor spans and **simulated** costs and budgets. It covers growth, joining, insufficient budgets, departure, return, pause and stale callbacks. At 128K the three synthetic owners fit, two fail. There is no live KV migration API. Rebuild and replay is measured only in the tiny pipeline. Native GPU loss, moving recurrent state and standby promotion are untested.

## Requirements for model-cache

The experimental [ArtifactProvider](artifact.ts) accepts a pinned manifest entry and returns a File with provenance. The local-file path persists nothing. Otherwise the worker streams a CORS fetch through incremental SHA-256 into a transactional OPFS writer keyed by digest. A truncated, oversized or wrong file rejects before commit. Every cache hit is rehashed. Force fresh replaces that artifact after verification. Clearing removes the dedicated directory for this origin. There is no global storage lock. Stop other runs before clearing. A browser without OPFS can use the local file picker. An OPFS file is browser-managed storage with no guarantee of SSD, mmap, retention or instant reclamation.

A shared replacement should provide cancellable open/readRange/close, immutable manifests with byte lengths, licenses, digests and template identities, coalesced requests, per-range verification for partial loads, quota reservation for atomic replacement, resume and eviction with active leases. Keep the same File-compatible range access for wllama. Handle servers ignoring Range. The Q4 URL returned HTTP 206 and a 64-byte GGUF prefix for bytes 0–63 during inspection. Never cache activations, prompt fragments, KV, token logs or private filenames. Shared origin storage is accessible to other applications on the same origin. Isolate real sessions on a dedicated origin, audit crash reporting and OS swap separately.

## Proposed next adapter

Expose discover, estimate, reserve, load, prefill, stream, pauseAtBoundary, replace, cancel and dispose. Pass AbortSignal to blocking operations and return a typed failure (unsupported operator, budget, allocation, timeout, lost owner, stale epoch or integrity). Require a versioned operator and tensor manifest before accepting a placement. Report actual layer ranges and measured memory after loading. Accept only bounded activation frames and a verified request cursor. Use a single runtime for all supported models. These interfaces are proposals pending the owner's decision.
