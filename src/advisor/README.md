# Choosing a model for a changing room

Use [adviseProfiles](index.ts) to compare complete offers at a safe note boundary. Hydra supplies consenting devices, net budgets, task scores and recent measurements for each deployment. The result is advice. Hydra still owns scheduling, document protection, membership and failover.

- **Simulation** uses [estimateProfile and planProfileRanges](memory.ts) for previously inspected GGUF layouts. A memory fit says nothing about supported kernels, successful allocation, speed or Dutch note quality.
- **Selection** considers measured local FP16-KV sessions and the existing [Qwen2.5 stage adapter](../distributed/). A `scenario` is never selected. Unsupported 35B splits and expert paging belong in simulations. Omit measurements for unverified deployments.
- **Execution** stays in the corresponding public API. Validate the selected artifact digest, backend, worker configuration and actual state before publishing any output.

## Example

The catalogue is optional. Importing the library never fetches weights. The device profiler is supplied by the app. In TypeScript enable `resolveJsonModule` or read the [catalogue](../../lab/catalog/models.json) as JSON.

```js
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import { adviseProfiles, advisorDevice } from '@hydra-mesh/distributed-llm/advisor'
import { detectDevice } from '@hydra-mesh/device-profiler'

const laptop = advisorDevice({
  id: 'local', ramBytes: 10e9, threads: 2, jspi: 'Suspending' in WebAssembly,
}, await detectDevice())

// Illustrative numbers only. Replace prompt counts and measurements per deployment.
const model = models.find(m => m.id === 'Qwen3.5-4B-Q4_K_M')
const short = {
  id: 'local-4b-2048', route: 'local', model, contextTokens: 2048,
  owners: [{ id: laptop.id, end: model.layers, threads: 2, extraRamBytes: 1e9 }],
  promptTokens: 1800, growthTokens: 200, incomingPerSecond: 4,
  sample: {
    quality: .8, throughTokens: 2048, setupMs: 5000,
    prefillPerSecond: 50, decodePerSecond: 5,
  },
}
const longer = {
  ...short, id: 'local-4b-128k', contextTokens: 131072, workers: 3,
  sample: { ...short.sample, throughTokens: 131072, setupMs: 9000 },
}
const decision = adviseProfiles({
  devices: [laptop], offers: [short, longer],
  outputTokens: 64, minQuality: .75, maxNoteMs: 60000,
  active: { id: short.id, cachedTokens: 1750 },
  switchMs: 1500, minQualityGain: .02, minSavingMs: 1000,
})
console.log(decision.action, decision.selected, decision.options)
```

With a suitable two-thread JSPI browser, these **synthetic** inputs yield `switch`. The current allocation is 16 tokens short including the projected growth. Reloading takes an estimated 59.3 seconds including teardown and replay. If that is too long, the answer is `pause`. Never truncate the transcript to make an offer fit. Replace the illustrative sample with measurements from the exact profile at the relevant context and load. A short successful run cannot qualify 128K.

## Contract

- A stable offer ID must identify the exact revision and digest, tokenizer, runtime settings, allocation, ordered peers and their generations. Use a new ID after any change. An active ID may be absent from the offers after device loss. Only report an active ID for a valid current deployment.
- Count the complete rendered prompt separately for each model, including everything retrieved from the wiki. `growthTokens` is extra headroom before reassessing. The current request cost excludes this future growth. The configured capacity incurs its full KV estimate immediately. To test later requirements, rerun with the projected token count and each planned capacity, including 131,072. A smaller initial session is allowed.
- Supply no sample until the route, setup, model, observed backend, throughput and note quality are verified. `throughTokens` is the maximum tested filled length including output. Use a common quality rubric from Dutch decision, correction, entity, invention and recall tests. Score weights and minimum acceptable quality are app policy. Compare Q4/Q5/Q6/Q8 independently.
- For a local session only, supply a verified reusable prefix length. Use zero after loss or divergence. The stage API starts from scratch. Estimated milliseconds are setup plus switch penalty plus 1000 times (uncached tokens / prefill rate + reserved output / decode rate). A retained local session skips setup. Include model transfers in setup and communication in measured rates. The `backlog` blocker checks only whether prefill can outrun incoming tokens. It cannot guarantee that generation, Whisper and the rest of the workload keep up.
- Reject missing owners, budget overruns, unsupported context, testing gaps, insufficient quality and deadline misses. Compare remaining options by descending quality, ascending note time, then fewer owners and input order. While the active deployment qualifies, require at least `minQualityGain` for a quality increase or a saving greater than `minSavingMs` at equal quality. Both default to zero. A lower quality offer can take over when the incumbent fails.
- `start`, `keep` and `switch` include the selected ID. `pause` leaves it undefined. Each option shows blockers, time, remaining capacity and per-owner memory and threads. Malformed input throws `PlacementError`. A valid request with no candidates returns `pause`.
- Switches assume **release before reload**. Fence callbacks with a new generation, stop and release old owners, recheck actual budgets and leases, then replay from the application's RAM transcript. Rebuild stale plans after loss, disposal or a pressure update. Old heaps may linger. Delay the next load until there is headroom. There is no live KV transfer. Transcription and editing should continue if inference pauses.

## Hardware and topology

[advisorDevice](device.ts) accepts the public capability shape from the installed [profiler](https://github.com/hydra-mesh/device-profiler/tree/98e2b55d3d061a8869cdb7c9d129d14b8ea25dfb) and [reviewed revision](https://github.com/hydra-mesh/device-profiler/tree/249835e55d51442945da9cd5e498530175aa94b3). Give each device a net LLM allowance after speech, other apps and user limits, including what the current LLM already occupies. Reassess on profiler pressure or visibility changes. Logical processors cap a thread grant. Missing thread support leaves one thread. Neither rough RAM hints nor maximum WebGPU buffer sizes determine budgets.

For a discrete GPU, `movedBytes` deducts offloaded data from host usage. Include any host mirrors in `extraRamBytes`. For unified memory, GPU usage also counts toward RAM. Include GPU staging in `gpu.extraBytes`. Reserve temporary copies, dequantization, runtime overhead and safety margins explicitly. WebGPU requires JSPI, shader-f16 and independent verification of hardware and effective offload. Local CPU RPC workers require JSPI and multithreading. Each adds two 16 MiB rings, a 64-byte header and a pool of the same width as the primary runtime in wllama 4.1.0. The estimate charges these channels automatically as `rpcBytes`. Reserve other overhead separately. `threads` limits each runtime and optional `poolThreads` caps the sum of their configured widths. The sum does not imply continuous utilization. The aggregate WASM32 heap check is only an upper bound. Individual tensors, device buffers, alignment or scratch space can still prevent loading.

For `stages`, pass `digest: modelDigest` and one thread per owner. Use contiguous exclusive end positions from [planStages](../distributed/planner.ts), coordinator first. The pinned adapter accounts for FP32 KV and WASM rounding. Other GGUF models only have hypothetical external splits here.

The [scheduler prototype](https://github.com/hydra-mesh/workload-scheduler/blob/f547c1d0262b7593a7357c0627d82e11f1688e37/scripts/scheduler.mjs) allocates independent whole work units and learns rates with `observe`. Transformer stages are stateful, ordered and have different sizes. Use the prototype for independent tasks. A scheduler integrating these offers should reserve the whole selected group atomically, fence changed owners and feed model-specific timings back to future assessments. No mandatory dependency or change to that repository is needed for advice.

## Reproduce the hypothetical split

Run `node src/advisor/scenarios.mjs` and `SEED=7441 CASES=5000 node --test tests/advisor.test.mjs` from the repository. The simulator uses decimal GB, a synthetic 2 GB reserve per owner, ordered costs of 1, 2 and 3 ms per layer and 4 ms per helper boundary. It reports all fitting Qwen3.6-35B-A3B variants, largest file first. The table shows each first result. Layer counts follow device order.

| Budgets in GB | 4,096 positions | 98,304 positions | 131,072 positions |
|---|---|---|---|
| 16 + 8 | UD-Q3_K_M 33/7 | UD-Q3_K_M 30/10 | UD-Q3_K_M 28/12 |
| 16 + 12 + 10 | UD-Q6_K 18/14/8 | UD-Q6_K 17/13/10 | UD-Q5_K_M 18/14/8 |
| 12 + 10 after loss | UD-Q3_K_M 23/17 | UD-Q2_K_XL 27/13 | UD-Q2_K_XL 26/14 |
| 16 + 16 + 16 | Q8_0 14/15/11 | Q8_0 13/14/13 | Q8_0 13/14/13 |

At 131,072 tokens the UD-Q4_K_M variant requires an estimated 22,134,528,992 bytes of weights including header, 2,684,354,560 bytes of FP16 KV and 65,863,680 bytes of recurrent state. Only 19,568,525,312 weight bytes belong to routed experts. A hypothetical single 1 GiB expert cache would reduce this persistent estimate from 24,884,747,232 to 6,389,963,744 bytes. All weights must still be readable. The estimate excludes page cache, temporary selected experts, extra copies, runtime and IO costs. A RAM disk consumes RAM.

`planProfileRanges(model, contextTokens, devices, expertCacheBytes?)` uses the existing ordered [Device](../placement.ts) budgets. It charges shared tensors and the header to the first device. The optional cap applies **per owner** to its routed experts. Omission keeps all weights resident. Estimate actual IO penalties separately when supplying per-layer times. The result is a hypothetical layer split. It does not route individual experts across peers.

**Comparison with the current scheduler.** Running `new Scheduler([1, 1, 1]).allocate(40)` from the revision above returns 14/13/13. Assigning that many contiguous UD-Q6_K blocks at 98,304 positions would charge 13.531/11.735/12.122 GB including reserves. The third owner has only 10 GB. The model-aware 17/13/10 split uses 15.837/11.735/9.816 GB. This counterexample uses synthetic equal scores. The batch API assumes independent, similar work units and has no per-layer memory contract.

## Initial inventory and storage

[Session planning](session.ts) requires no runtime import. `planSession` returns the ordered alternatives, required transfers, optional copies and per-device placement. Use `projectedStorage` to simulate remaining space for a fallback. Send each laptop its own `deviceAssignment` through the host. See the [integration guide](../runtime/) and [working example](../../examples/session.mjs).

## Host-controlled scheduling

Use `assessProfiles(request)` for the same eligibility checks as `adviseProfiles` in original offer order, without ranking or selecting anything. The host supplies any task scores, owns reservations, and can keep the optional recommendation separate from its scheduler.

For Qwen3.6-35B-A3B, enumerate two-owner scenarios for a fixed layer boundary. Both budgets below are net decimal bytes after host reserves. Run the function again for each quantization, context capacity or split of interest.

```js
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import { hybridOptions } from '@hydra-mesh/distributed-llm/advisor'

const q4 = models.find(m => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')
const options = hybridOptions(q4, 131072, 20, [11e9, 15e9])
```

The first feasible plan assigns the routed experts of layers 16–19 (zero based) to the second device. Model state stays on the layer owners. Estimated persistent bytes are 10,926,999,264 and 13,957,747,968. Each position needs five round trips, including the stage handoff. A different layer split might cost fewer trips. Compare measured latency and available compute before choosing.

Each entry has `kind: 'scenario'`. Zero entries means this split cannot fit with fully resident weights and FP16 KV under the supplied budgets. Entries are ordered by increasing number of moved banks (all 256 routed experts for one layer). Plan changes require separate coordination. The [research worker](../../lab/moe/) only runs the pinned Q4 at split 20 with FP32 state, disk reads and a bounded cache.

## Disk-backed Qwen3.6 session planning

Use [planQwen36Session](session.ts) with `quantizations` in preference order. The default is UD-Q4_K_M. Pass the same quantization as the fifth argument to `qwen36Memory` when evaluating a different model. The shared session planner handles verified inventories, optional copies and transfer budgets. The dedicated entry point supplies the pinned profile, charges FP32 KV on the actual attention owners, and reserves each device's chosen `cacheBytes` inside its net RAM grant. [qwen36Memory](qwen36.ts) estimates the persistent bytes for a specific range. Budget separately for WebAssembly, temporary allocations, browser overhead, tokenizer and concurrent tasks.

The [reproducible simulation](../../lab/fleet/budgets.mjs) compares short and long reservations with the same inventory. Every result is still a scenario. Validate current grants and measured latency before activating the [runtime](../runtime/README.md). Sending parts to a device does not authorize inference there. The scheduler retains the final decision.
