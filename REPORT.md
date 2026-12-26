# Choosing Hydra's browser inference path

## Executive finding

Keep **wllama 4.1.0 and its matched llama.cpp** as the local reference. Start on one device, reserve capacity for speech, and split only when a measured capacity or deadline constraint calls for it. Prefer a small, versioned contiguous-stage interface with the embedding and output projection on the coordinator for the next experiment. Keep the existing JavaScript RPC bridge for comparison on trusted lab machines. **No production engine or checkpoint is approved.**

A single model really generated across three independent browser processes on one host. Keeping the projection local cut measured two-browser traffic by 56×. Local execution remained faster. The tiny decoder demonstrated an actual per-owner allocation advantage and correct replay after a browser died. Large Dutch notes still need human review. Hardware GPU execution, cross-machine speed and a populated 128K session are open gates.

**Evidence scale.** PASS means the stated check ran successfully. FAIL means the criterion was missed. PARTIAL limits the claim to the observation. BLOCKED means a required resource or runtime was unavailable. UNTESTED means no trial. Unless specified, this is Linux x86-64 on one AMD EPYC VM, four CPU equivalents, 16 GiB cgroup memory, no physical render adapter. Browser processes share that machine. Source-only features, simulations and earlier native trials are identified separately.

## Performance and ownership

**High confidence for these fixtures, low for extrapolation.** [Qwen runs](rpc/results/summary.json), [protocol and buffers](rpc/README.md), [layer runs](stage/evidence/isolated.json). Matched Qwen2.5 0.5B Q4_K_M, 512 context, greedy, three requests of 16 predicted tokens per placement. The first request includes cold prompt processing. Medians use all three trials. Byte counts use 42 interior decode steps per mode. Load is one observation excluding discovery, reading the client Blob and remote bootstrap.

| Qwen placement | Load s | Median decode tok/s | ggml bytes/step | Median data frames/step |
|---|---:|---:|---:|---:|
| One CPU | 2.12 | 19.18 | 0 | 0 |
| Extra local RPC | 3.41 | 15.91 | 0 | 0 |
| Remote blocks and projection | 26.64 | 9.66 | 615,436 | 8 |
| 13 remote blocks, 11 local plus projection | 14.07 | 13.33 | 10,958 | 3 |
| 9 and 8 remote, 7 local plus projection | 18.88 | 12.31 | 21,916 | 6 |

**PASS.** All 48 streamed text pieces per mode agreed. The trio's transformer owners held 2.25, 2 and 1.75 MiB KV. Exact token IDs were checked separately for Stories260K. No logit tolerance or bitwise Qwen equivalence is inferred. RPC counts omit framing, acknowledgments, retransmits and lower-level protocol bytes. A frame needs an application reply and directions can overlap. The remote projection sends the 151,936-way float logit vector home. Split replaces that readback with 896 floats, plus other traffic. Startup still pushes 137.82 MB in the two-browser split. At a hypothetical 100 Mbit/s that alone costs at least 11 s. A shard-aware loader should fetch verified ranges directly on the owner.

**Qwen3.5 4B · PASS on a short correction.** [Hybrid RPC follow-up](rpc/README.md#hybrid-model-follow-up) returned “Daan heeft de sleutel.” in both trials per placement. Solo reached 2.69 and 2.71 decode tok/s, split 2.43 and 2.62. Load rose from 14.92 to 70.66 seconds with 1.18 GB of RPC traffic. Both processes held attention and recurrent state. Eight steady interior callback intervals carried 24,282 bytes each, with much larger early intervals. High confidence in feasibility on this host, low confidence in speed estimates from eight predicted tokens per request.

**PASS for capacity under enforced tensor budgets.** For the five-layer Stories model each owner loaded only its assigned blocks. The 1,695,488-byte solo allocation failed at 800 KiB. Three browsers needed 756,992 / 625,664 / 312,832 bytes of weights and KV and matched all 64 greedy IDs. No OS memory exhaustion was required. Median throughput including setup over three trials was 671 tok/s for one local worker, 376 for two local workers, 224 for two browsers and 175 for three. Each helper cost one blocking request plus response, 552 application bytes per token. This tests contiguous stage semantics on a different model and implementation. It cannot isolate how much faster a comparable Qwen stage protocol would be.

**When could distribution win?** For one sequence add each stage's execution time, transfers and synchronization. The sum must beat solo latency, including any extra startup amortized over actual requests. Two equally fast memory-resident owners have little reason to win. Avoiding paging, allowing a faster backend to handle part of an otherwise slow model, or overlapping independent prefill chunks could change the result. A single greedy decode cannot overlap consecutive dependent tokens. No speed crossover was measured. At the observed medians split would need to save about 23 ms per token just to match the local decode rate. Repeated collectives make tensor parallelism unattractive on Wi-Fi. Test activation compression against exact outputs before reducing precision.

## Runtime and hardware

The [candidate matrix and source trace](rpc/TECHNOLOGY.md) distinguish the released engine from upstream plans. The npm release examined is still 4.1.0. The private JS interception preserves exact upstream WASM and shared-memory synchronization on each endpoint. It depends on private methods, a ring layout and a matched ggml protocol, and sends unrestricted backend commands. Never expose it to unknown peers. The older LLMlet demo answered Paris with two browser processes. Current LLMlet and wllama RPC majors 8 and 12 are incompatible. Pooled is a useful WebGPU reference but has no qualified CPU path here. Native Skippy, Mesh and Prima remain [historical comparisons](HISTORY.md). A second inference stack and an unrestricted RPC fork carry substantial maintenance and security costs.

**CPU · PASS.** [Single-host suite](lab/README.md) uses Chromium 156, a different 46-token prompt and a 2048-token context. One, two and four threads gave median 11.44, 14.81 and 23.76 decode tok/s. The four-thread run reached 45.48 prefill tok/s. Treat these separately from the RPC experiment. A second local worker can extend addressable capacity. It also brings another runtime, heap and thread pool.

**GPU · BLOCKED for physical inference.** [Adapter probe](tests/results/gpu.jsonl) found no default adapter. Forced SwiftShader computed 1024 correct integers with 1 GiB buffer and binding limits, no shader-f16. The GPU-requested note completed without proof of accelerator use. Generic ggml offload logs count CPU RPC too. Verify WebGPU model buffers and hardware counters on the laptop, check copy and readback stalls, and compare zero, eight and full layers. Co-located CPU/GPU and mixed remote GPU execution have no measured advantage here. Remote wllama RPC workers in this experiment are CPU-only.

**Browser constraints.** The threaded build needs SharedArrayBuffer and cross-origin isolation. Use COOP same-origin plus COEP require-corp, with CORS for external models. JSPI or compatible asynchronous file reads are required for RPC. The app disables automatic external compat downloads. WASM32 has a 4 GiB address space per memory, actual reservation and allocation may fail earlier. A 512 MiB injected maximum failed and 1024 MiB passed on the short 0.5B case. Memory64 is not used by this package and does not provide physical memory. Device memory hints, storage quota and individual GPU buffer limits cannot be added to create a budget.

## Browser qualification

[Hosted matrix](https://github.com/hydra-mesh/distributed-llm/actions/runs/51871538824) checks three browser engines for layout and invalid-worker recovery, then runs the full model split in independent Chromium processes on each runner. [Live HTTPS measurements](tests/README.md) include CORS download, OPFS, WASM, threads, repeat runs, JSON and a three-browser WebRTC test using local signalling. Microsoft Edge and Apple Safari need branded-browser tests. Playwright WebKit is an engine check.

| Environment | Local | Distributed |
|---|---|---|
| Linux Chromium 156 / Playwright Chromium 161 | PASS CPU Qwen and 161 live HTTPS | PASS on 161, local signalling, two and three browser processes |
| Linux Playwright Firefox 162 | PASS local Qwen Q4 and Stories | FAIL default host-only discovery, PASS numeric host diagnostic including recovery |
| Linux Playwright WebKit 27.2 | PASS local file Qwen after worker URL fix, OPFS in persistent context | FAIL default host-only discovery despite host candidate |
| Windows Server 2022 and Ubuntu 24.04 CI | PASS layout and integrity checks across all three engines | PASS Chromium Stories on same runner |
| macOS 15 Intel CI | PASS same UI checks | FAIL default Chromium discovery twice, PASS with numeric ICE test flag |
| Edge, Safari, physical LAN, mixed hardware | UNTESTED on owner laptops | BLOCKED in this host environment |

[History](HISTORY.md) reports zero ICE candidates under an earlier managed Chromium policy. The Playwright Chrome build here did gather them. The scoped isolation service worker can reload Pages on first access. Test private browsing separately. Public Nostr signalling can expose metadata and was excluded from the automated room trial. Hosts do not require any remote inference service.

## Model selection and note quality

**No autonomous note writer qualifies.** [Original fixtures and rubric](lab/README.md), [paired prompt comparison](lab/paired-scores.md), [workflow](https://github.com/hydra-mesh/distributed-llm/actions/runs/51871183978). Synthetic Dutch and Flemish material contains three positive and three negative decisions and three short notes, with one greedy response per prompt. Correct decisions and faithful summaries are independent requirements.

| Setup | Gate | New facts retained | Main error |
|---|---:|---:|---|
| Qwen2.5 0.5B Q4 | 3/6 | 6/7 when forced to write | Rejected every positive and copied dialogue |
| Qwen3.5 4B Q4 original | 3/6 | 3/7 | Invented an opened gate, asserted an attack and reversed a payment |
| Qwen3.5 4B Q4 revised | 6/6 | 4/7 | Wrong giver, Thror became Thoor, decision reported as action |

The revised instruction explicitly separates in-world outcomes from talk about rules and asks for the last correction, named characters and no added consequences. The model now got Brin's payment and purpose right but still repeated the obsolete plan. It retained the knockout and survival and missed both key facts under strict entity matching. All three notes were understandable Dutch. Only combat and payment retained the correct names and bindings. The last two notes exceeded one sentence. The paired Actions runner took 14.82 → 22.94 s median per decision and 25.02 → 32.53 s per note. The revised wording was written after seeing the first errors. **Low confidence** outside these exact examples. Test on unseen scenes and blind human ratings before choosing 4B. Use the revised prompt only for supervised trials.

**Detail control · FAIL.** On a [new scene](lab/README.md#following-requested-detail), 4B met both sentence counts and corrected Jef to Nox. The compact response omitted Sira and included the location against instructions. The longer response reused a previous city, substituted player Tom for character Bor and lost the time of the decision. Neither included the complete transfer. One observation per setting, separate from the paired comparison.

**Quantization.** [Matched 0.5B sweep](lab/precision.json), three short trials per file. Q4_K_M / Q5_K_M / Q6_K / Q8_0 / FP16 produced median 28.13 / 26.12 / 27.60 / 28.81 / 7.13 decode tok/s. Q8 prefill was 84.72 vs 45.51 for Q4 and the measured loaded PSS increase was 1083 vs 689 MiB. Fixed order, kernel differences and variable VM speed limit this comparison. Q5 and Q6 negated the corrected gift, Q8 and FP16 reduced the note to names. Higher precision alone did not rescue this diagnostic model. Do not extrapolate its ordering to 4B or GPU kernels.

## Memory and the long-session target

**Largest model run here** was 4B Q4_K_M. At 2K the monolith used 2603.5 MiB model buffers, 64 MiB attention KV and 50.25 MiB recurrent state. Peak sampled total browser proportional set size (PSS) was 4326 MiB. At 131072 positions three local RPC workers held 4096 MiB KV, 50.25 MiB recurrent state and, with the coordinator, 3100.82 MiB weights. The extra 497 MiB matches a duplicated tied embedding. Loaded PSS was 8075 MiB and sampled peak 8471 MiB. Short generation worked. On this recurrent configuration both short requests reported zero reused tokens.

A 35B A3B Q4 variant alone is 22.13 GB before KV, staging, recurrent state, copies and ASR. The 16 GiB VM cannot admit it resident. Active expert count lowers compute without removing the need for the other weights. Disk expert reads remain unqualified. The current wllama RPC path rejects disk MoE. A 128K f16 full-attention term for this architecture adds about 2.5 GiB. Never sum advertised system and GPU memory on a unified machine. No measured maximum for consumer devices follows from this VM.

[Qwen2.5 memory sweep](lab/memory.json) allocated 2, 8, 16, 32, 64, 96 and 128 Ki tokens. At 32K f16 KV required 384 MiB. Q8 and Q4 KV reduced that to 204 and 108 MiB. Q4 changed even the first word. Prefer f16 until recall is measured. KV resides within heap memory and contributes to PSS. Do not sum those metrics. At 128K allocation the total PSS was 2468 MiB, still 2419 MiB 500 ms after exit, then 162 MiB after page closure. That shows delayed reclamation risk, without proving a leak.

**Longest verified populated prompt · PASS for marker recall, PARTIAL for instruction following.** [Qwen2.5 experiment](lab/recall.json) placed VELD-73 before repetitive Dutch filler. The first 2098-token prompt took 37.66 s to prefill. The follow-up reused 2085 positions and evaluated 15 more in 0.59 s. Extending to 8242 positions cost 160.96 s of prefill. A rephrased 8244-token prompt reused 8229 and evaluated 15 more in 1.98 s. It recovered the code within a sentence despite a code-only request. This is one marker in simple filler. It says little about retrieval among contradictory conversations. Two historical CRD3 episodes tokenized to about 53K and 56K before instructions, making the 0.5B context insufficient for whole episodes.

**120K · PARTIAL.** [Bounded Qwen3.5 4B request](lab/screen.json) used 120031 actual prompt tokens, no cached prefix. This is the size submitted. The last confirmed progress was 512 positions in 103.893 engine seconds, or 4.93 tok/s. The callback arrived at 152.53 s wall because reporting lagged. We cancelled at the rate cutoff. At that pace 120K would take 6.76 h before further attention cost, generation or contention. No claim of 120K recall or a universal upper limit. The [full marathon command](lab/README.md) removes the screening cutoff.

## Protecting the session

[Contention suite](lab/contention.json) and [reserved CPU follow-up](lab/reserved.json), real audio-fusion on synthetic frames and a separate real Whisper Large V3 Turbo Q5_0 call. Three requests per condition on the Q4 diagnostic, same VM.

| LLM threads | Concurrent work | Median decode tok/s | Median response s |
|---:|---|---:|---:|
|4|None|30.79|1.38|
|4|Mixer|33.13|1.18|
|4|Mixer and two-thread Whisper|0.32|49.13|
|2|None|12.55|2.29|
|2|Mixer and two-thread Whisper|12.53|2.94|

Thread contention strongly affected this machine. Noise could explain the mixer-only difference. In the overloaded run 76 of 5839 mixer callbacks had gaps above 40 ms, with a 231 ms maximum. Neither loaded Whisper comparison established real-time transcription. [Control](lab/asr.json) produced correct words from 4.45 s speech in 177.33 s, including fixed per-call cost. Reserve ASR capacity and use another device or a qualified GPU profile for speech. Separately, a real 16 MiB file roughly halved story-model throughput, with no reliable benefit from fixed sleeps. Defer bulk distribution and check latency under load.

**Bounded stability · PASS.** [Hosted repetition](tests/README.md#repeatability-and-endurance) yielded 30 identical Qwen answers and 120 exact Stories comparisons across four placements, then passed cancellation and owner loss. Browser PSS after Qwen generation increased about 5 MiB from first to last trial. Long-duration stability remains open.

**Recovery · PARTIAL.** [Small decoder](stage/evidence/isolated.json) detected a failed request in ~2 s and reached the next correct output 41 ms later by replaying six IDs. [Qwen split](rpc/results/recovery.json) took 6.85 s from injected owner loss to the next valid piece and 7.25 s to completion after a local rebuild. One trial each. A new lease fenced old results. Rebuild requires solo capacity or another feasible placement and surviving RAM input. State transfer, surprise coordinator loss, physical sleep and repeated churn remain unproven. At long contexts, replay can be much more expensive than copying state, but no interoperable migration API was demonstrated. Keep a warm replica only if measured recovery deadlines justify its extra memory.

## What to build if approved

**Medium confidence in the design, high in the need for further qualification.**

1. Keep session membership and replicated input independent of worker ownership. Reuse device-profiler observations, peer-network authentication, requests and verified files, brand assets and audio-fusion. The transcription repository is still evaluating runtime profiles. Consume its chosen public worker later. [Scheduler and model-cache requirements](src/README.md) include budgets, digest identity, OPFS ranges, lease semantics and a [simulated reconfiguration trace](tests/results/simulation.json).
2. Keep stock local inference for immediate availability. Request an upstream hook for RPC worker creation and metrics. Keep low-level RPC restricted to controlled evaluation. Prototype a narrow llama.cpp stage entry point with a fixed model, allowed graph operations, per-stage KV and recurrent state, shape validation and a monotonic position. A private hook is fragile. A full maintained fork incurs ongoing changes to model graphs, operators and backend memory. Avoid deciding on that cost before the larger split is qualified.
3. Put the projection and sampler together. Batch prefill within message and memory limits. For a 2560-wide residual, two FP32 activation crossings cost 20,480 bytes per token before headers. FP16 halves that estimate. With 20-byte metadata, up to 12 full FP32 positions fit in one 128 KiB body. Measure output drift before compression. Distribute verified immutable shards ahead of the session. Reserve transient space for staging, duplicated tensors and browser reclamation delays.
4. Disallow inference when a realistic profile cannot maintain session deadlines. At 120K over five hours the system needs 6.67 input tokens/s on average even before generating notes. Retain the transcript separately in volatile memory. Test incremental prefill, bounded recent context and a confirmed-fact summary in parallel with a full-context reference. Treat any lossy strategy as a product decision. Always surface editable drafts.

| Available devices | Initial experimental placement |
|---|---|
| One limited CPU | 0.5B Q4 for diagnostics. Start with one or two threads. Do not silently drop facts based on its gate. |
| One capable CPU | Try 4B Q4 supervised on short windows. Measure the actual Whisper backlog before increasing threads. |
| Several CPUs | Separate audio and speech from generation. Keep the LLM local when it fits. Split for measured memory pressure with reserved fallback space. |
| GPU laptop plus CPU devices | Verify full and partial offload, compare isolating ASR on another capable host. Start with one local GPU owner if proven. Remote CPU participation is a capacity experiment. |
| Several GPUs or 35B target | Hardware study only. Verify per-adapter storage limits and unified-memory pressure, then compare contiguous ranges against one GPU. |

**Priorities before production**

1. Enlarge the Dutch blind evaluation, including independently authored corrections, multiple detail settings, false negatives and unsupported facts. Evaluate a stronger checkpoint before automating edits.
2. Run the [laptop protocol](tests/README.md) on Wi-Fi and wired LAN with Chrome, Edge, Firefox and Safari. Capture per-device RSS, GPU activity and thermal throttling. Verify default signalling separately from numeric ICE diagnostics.
3. Instrument prefill and decode under real Whisper and file contention. Require an end-to-end four-to-five-hour run with a populated history, continuation and recall checks. Measure prefix hit rate, replay horizon, allocator peaks and stale leases on sleep and rejoin.
4. Compare a restricted Qwen stage API, demand-loaded weights and CPU/GPU mixtures with the measured RPC control. Resolve upstream hooks, package redistribution and a dedicated origin before private-session use.
