# Workload scheduler integration

Import the [public API](index.ts). Hydra owns consent, peer selection, membership, scheduling across applications, transcript retention and fallback policy. The library owns inference workers, validated layer execution, in-memory KV and inference traffic. No scheduler is required to run it.

## Budget and placement

[Device](placement.ts) contains a unique id, **budget** and **reserve** in bytes, positive measured **msPerLayer**, and nonnegative **boundaryMs**. Supply the available budget after other workloads and the user's limits. Reserve extra room for staging, JS, browser overhead, GPU copies and safety margin. Do not count unified memory twice. Charge discrete host RAM and VRAM separately before entering the scalar planner.

```ts
import { planStages, validateStages, generateStages, newSessionId,
         peerNetwork, type Device } from '@hydra-mesh/distributed-llm'

// Synthetic timings. Use the actual authenticated room peer ID for the helper.
const devices: Device[] = [
  { id: 'local', budget: 450e6, reserve: 80e6, msPerLayer: 12, boundaryMs: 0 },
  { id: helperId, budget: 230e6, reserve: 80e6, msPerLayer: 16, boundaryMs: 6 },
]
const context = 128
const candidate = planStages(devices, context)
const options = {
  source: file, context, budgetBytes: devices[0].budget - devices[0].reserve,
  targets: candidate.targets, session: newSessionId(), generation: 1,
  transport: peerNetwork(room), prompt: promptIds, maxTokens: 16,
}
const owners = validateStages(options)
// Communicate the exact session, context and ranges to consenting helpers.
// On each, install serveStage with its own source and budget minus reserve.
const result = await generateStages({ ...options, onState: state => console.log(state) })
```

* **Theoretical.** [planStages](distributed/planner.ts) requires the coordinator first. It assigns at least one layer to the coordinator and may skip helpers. The minimum serial estimate over the ordered candidates adds per-layer time and one incoming cost per helper. Exclude coordinator projection from layer times and add it separately for each generated token. Include transport round trip and framing in boundary estimates. Neither startup nor replay is in the objective.
* **Validated.** [validateStages](distributed/index.ts) checks ranges, context allowance, replay and local admission. Check remote budgets separately. [estimateStage](distributed/model.ts) returns exact file spans, weight bytes, 64 KiB rounded WASM heap with scratch, and FP32 KV for one sequence. Per-stage tracked bytes exclude temporary messages, hashing, tokenizer and worker overhead. Reserve at least the largest read plus copies and measure browser PSS. Validate actual availability through [storage](storage/) or range providers.
* **Allocated.** The `allocated` callback occurs after local and remote workers have loaded and verified all groups. The protocol is a trust contract with the peer, not proof against malicious participants.
* **Running.** The first full activation traversal triggers `running`. Metrics include observed owner ranges, setup ms, per-owner call times, activation bytes, request count, synchronization time and replay cost. Wait includes remote compute. Never add it to remote compute again. Application callbacks must be synchronous and nonthrowing. `released` follows local termination and best-effort remote release. A disconnected browser can retain resources until expiry or teardown.
* **Reconfigure.** Keep a random session and monotone generation counter. Use [Cursor](placement.ts) to admit only consecutive results from the current attempt. Abort, await settlement, dispose helpers and update the plan. Replay the original prompt and confirmed IDs as shown in the [protocol guide](distributed/). Budget for old and new heaps overlapping during GC. A pause is a publication boundary, not a distributed KV checkpoint.

For a new device compare expected remaining savings with measured model setup, transfer and re-evaluation of all confirmed positions. Reassess after device loss, sleep, a new generation of a peer, model eviction, speech backlog or a budget change. Use per-peer trial data. PSS and soft browser estimates do not guarantee future allocation.

## Other runtimes

[footprint](profile.ts) accepts [known GGUF profiles](../lab/layers.json). This estimates f16 KV (512 bytes per Qwen2 layer per position) or hybrid attention and recurrent state for the pinned 4B family. Add shared tensors once per residency and charge replicated tied tensors to each owner. This estimate excludes runtime workspace. [plan](placement.ts) accepts arbitrary additive per-layer costs and may skip the first device. The lower-level `solve` accepts a monotonic range byte estimator and requires the first owner when supplied. Neither function changes wllama's internal allocation. [Simulation](../tests/scenarios.mjs) demonstrates joins and budget changes with synthetic costs.

[loadLocal](local/) exposes startup, actual backend, worker counts, buffer diagnostics and generation timing. Its maxModelBytes limits input size only. The thread count and CPU worker option do not assign external ranges. Never present arbitrary 4B assignments as running. [device-profiler](https://github.com/hydra-mesh/device-profiler/tree/98e2b55d3d061a8869cdb7c9d129d14b8ea25dfb) can supply observations. Measure the selected model itself before scheduling.

## Historical implementation

[engine.ts](engine.ts) and [artifact.ts](artifact.ts) remain comparison fixtures. The [bench](bench/) uses the public entry points. The separate [Stories decoder](../stage/) has a fixed five-layer contract. [Unrestricted RPC](../rpc/) is for isolated loopback research only.
