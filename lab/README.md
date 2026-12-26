# Single-host browser laboratory

**Scope.** These are synthetic inputs in real Chromium on a Linux VM, headless, four CPU equivalents and a 16 GiB cgroup. The host identifies as AMD EPYC 9V74. All model inference here uses CPU. The operating system, browser build, model SHA-256, runtime options, outputs and raw timings are in the JSON files. No user prompts, browser profiles or session state are read. The optional CRD3 token count check stores only counts and provenance. No actual-play text is redistributed.

## Reproduce

From repository root after `npm ci`, on Linux with Python 3, curl, a recent system Chromium and sufficient RAM, use the commands below. Set `CHROME` to override `/usr/bin/chromium`. Each suite **replaces** its own JSON file here. Use a disposable checkout to keep prior results. Model files live outside the repository. Set `MODELS` to an absolute path for another location.

```sh
python3 lab/fetch.py q4                         # 491 MB
node lab/run.mjs cpu
node lab/run.mjs memory
node lab/run.mjs quality
node lab/run.mjs recall
python3 lab/fetch.py q5 q6 q8 fp16              # 3.11 GB
node lab/run.mjs precision
python3 lab/fetch.py 4b                         # 2.74 GB
node lab/run.mjs large
node lab/stats.mjs lab/cpu.json lab/precision.json
node lab/verify.mjs lab/cpu.json lab/memory.json lab/quality.json lab/large.json lab/precision.json
```

For the contention experiment add the [Hydra mixer](https://github.com/hydra-mesh/audio-fusion/tree/d84f0a60a68864b7f4ca908f00c7d01c7d66b4c0), [Whisper configuration source](https://github.com/hydra-mesh/transcription/blob/5ec1fa488e31b4b4c26894417678a1a48c62a26a/bench/worker.js) and an FFmpeg build with Flite. The commands below assume the default model path and a fresh sibling directory.

```sh
git clone https://github.com/hydra-mesh/audio-fusion.git ../audio-fusion
git -C ../audio-fusion checkout d84f0a60a68864b7f4ca908f00c7d01c7d66b4c0
python3 lab/fetch.py whisper                    # 574 MB
npm install --prefix ../models @fugood/node-whisper-wasm@1.2.0-rc.3
ffmpeg -loglevel error -f lavfi -i "flite=text='The silver key is hidden in the castle. My friend will guard the bridge until dawn.':voice=slt" -ar 16000 -f f32le ../models/speech.pcm
node lab/run.mjs asr                            # Full Turbo call, may take minutes
node lab/run.mjs contention
node lab/run.mjs reserved                      # Two LLM threads instead of four
```

The runner binds a temporary loopback HTTP server with COOP/COEP and an allowlist for runtime assets. It sends a local File through Playwright, passes it directly to wllama, uses the GGUF chat template and requests greedy generation. File startup excludes model download and hashing. Hashing before launch warms the OS cache. A new page and runtime are created per configuration. Multiple trials on that runtime use an identical 46-token prompt, 16 generated tokens, seed 42, prompt cache disabled. No first trial removed. Newer runs include cumulative Chromium process CPU seconds during the request group. A value above elapsed seconds indicates parallel processing, with small accounting errors possible if processes exit. Browser time to first nonempty string and total time include message handling. Prefill and decode rates come from llama.cpp timings. Nearest-rank p95 for three trials is the maximum. These short sequential samples do not establish thermal behavior or statistical significance.

## CPU and local RPC

[CPU results](cpu.json) • **PASS** for generation on all five configurations with identical text on every matched trial. The released [wllama 4.1.0](https://www.npmjs.com/package/@wllama/wllama/v/4.1.0) WASM SHA-256 was `4479bbad00e1d88b434c846313ceac3e47b4fb96107e691546e78ea3d99f62f5`. It reports llama.cpp `b13358-08c00f2`. Chromium has JSPI and is isolated. The forced CPU path deliberately returns a null GPU adapter. Generic “offloaded to GPU” logs include RPC devices. Check the actual buffer names.

| Threads | Local RPC workers | Median prefill tok/s | Median decode tok/s | First text median / p95 ms | Load ms | Loaded PSS increase MiB |
|---:|---:|---:|---:|---:|---:|---:|
|1|0|17.23|11.44|2806 / 3146|3869|710|
|2|0|26.38|14.81|1831 / 1934|3885|681|
|4|0|45.48|23.76|1051 / 1292|2723|698|
|2|1|27.82|16.12|1733 / 1785|4109|779|
|2|2|28.84|16.56|1655 / 1734|4534|883|

Local RPC added worker pools. Playwright observed 3, 8 and 13 workers at the two-thread setting. The two-RPC case split KV and model buffers. Its modest difference from the two-thread monolith is confounded by pool size and run order. Prefer four threads here for isolated latency. For each monolith, cancellation at first text settled in 1.3–2.0 ms and the next full request matched. This measures cooperative cancellation after prefill.

## Model screen

[Artifact manifest](models.json) pins download revisions, byte counts and SHA-256 values. The GGUF and upstream model cards report Apache-2.0 for the Qwen candidates. Treat conversion, tokenizer and chat template as part of model identity. No weights are redistributed.

* [Qwen2.5 0.5B Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67) is a dense 24-layer GQA model with a 32,768-token training context. Each FP16 KV position needs 24 × 2 × 64 × 2 × 2 = 12,288 bytes.
* [Qwen3.5 4B](https://huggingface.co/Qwen/Qwen3.5-4B/blob/851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a/config.json) has 8 full attention and 24 recurrent layers. The FP16 full-attention term is 32 KiB/token. A 128 Ki-token cache alone requires 4 GiB plus recurrent state and checkpoints. Full-attention state grows with sequence length. Recurrent state depends on live sequences and saved checkpoints. Verify both on each runtime. Disable thinking for short notes.
* [Qwen3.6 35B A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B/tree/345d467b117d1fd5eda9b879a5988de9ae5f47a7) uses the Qwen3.5 MoE architecture and a separate Jinja template. Its 10 full-attention layers with 2 KV heads of dimension 256 need 20 KiB/token in FP16. Only 8 of 256 routed experts activate per token. All resident expert weights still count. **BLOCKED** for a resident CPU test on this host. [UD-Q4_K_M](https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/tree/a483e9e6cbd595906af30beda3187c2663a1118c) is 22,134,528,992 bytes, SHA-256 `ac0e2c1189e055faa36eff361580e79c5bd6f8e76bffb4ce547f167d53e31a61` per Hugging Face LFS. Disk expert streaming remains **UNTESTED**. An active parameter count cannot establish browser fit.

## Allocation and release

[Memory sweep](memory.json) • **PASS** for allocation. The worker module source is instrumented only for this sweep to expose the top-level `Module.wasmMemory.buffer.byteLength` after loading. It is the current linear memory size, including slack. No private malloc accounting. Application code, browser memory, other worker heaps and resident memory are separate measurements.

| Requested tokens | FP16 KV MiB | Heap MiB | Total loaded PSS MiB | Sampled loading peak PSS MiB | 500 ms after exit | After page close |
|---:|---:|---:|---:|---:|---:|---:|
|2048|24|697|929|1158|967|163|
|8192|96|721|1022|1240|1038|167|
|16384|192|826|1223|1336|1142|165|
|32768|384|1088|1322|1580|1247|163|
|65536|768|1505|1692|1917|1723|164|
|98304|1152|1923|2094|2324|2015|161|
|131072|1536|2341|2468|2685|2419|162|

**Do not add these columns.** KV is inside the heap and resident pages contribute to PSS. PSS sums proportional memory across Chromium processes listed by CDP using Linux smaps_rollup, including the browser baseline (~240 MiB before load). A 250 ms sample interval can miss peaks. Closing the page consistently returned PSS near 160 MiB. A short wait after exit did not consistently do so. A delayed GC or allocator retention could explain the observation. No persistent leak established. Other browser tests ran on this VM during this allocation sweep, so avoid using its elapsed times for ranking.

Contexts above 32768 are allocation stress only. At 32768, Q8_0 and Q4_0 K and V reduced KV to 204 and 108 MiB respectively. Q8_0 gave the same 16-token text as the CPU baseline. Q4_0 changed the very first word. One short test cannot establish quality. An injected 1024 MiB maximum for host-created worker memories passed at 2048 tokens. A 512 MiB cap produced **FAIL** with `std::bad_alloc` during weight loading as expected. The upstream wllama module normally tries an initial 128 MiB and maximum 4096 MiB for threaded WASM, reducing maximum by 128 MiB on reservation failure. This experiment overrides the constructor to force smaller limits. A successful virtual reservation does not ensure physical capacity.

## Dutch notes

[Cases](cases.mjs) • Each synthetic scene asks separately for the **decision** and, on all three positives regardless of prediction, the **note**. Gate score requires a trimmed case-insensitive exact JA or NEE. A positive means a new in-world fact. Out-of-character chat and recaps are negatives. Count true positives, false positives, false negatives, true negatives and invalid responses. A malformed response always scores zero.

For generation, count each reference fact once if entailed by the note, with the right entities and no contradiction. Omissions = seven minus hits across the three scenes. Count additional unsupported factual assertions separately. A swapped actor, object or recipient is an unsupported assertion. Score each note 0/1 on each of correct fantasy names and role bindings, grammatical Dutch, and one short sentence without meta commentary or old context. No partial credit within one fact. Evaluate content manually and inspect raw outputs alongside the counts. One reviewer, three positives and three negatives cannot establish field accuracy or rank close candidates.

[0.5B](quality.json) · [4B](large.json) · `node lab/score.mjs lab/quality.json lab/large.json` prints gate labels with notes and references. The 4B run uses a smaller batch and disables thinking. These are exploratory task outcomes, one response per prompt, Q4_K_M. Short UI and networking checks shared the host during portions of these two runs. Treat latency as illustrative. The raw `PASS` records execution, independent of utility.

| Model | Gate TP / FP / FN / TN / invalid | Median gate ms | Median note ms | Facts / 7 | Unsupported claims | Entity / Dutch / format passes out of 3 |
|---|---|---:|---:|---:|---:|---|
|0.5B|0 / 0 / 3 / 3 / 0|2138|3661|6|1|2 / 1 / 0|
|4B|1 / 1 / 2 / 2 / 0|12468|23345|3|5|1 / 3 / 3|

* **Key.** 0.5B copied both the false start and the correction. It kept the corrected gift and recipient but presented the old closed gate as a new fact. 4B kept the recipient and invented both the gate opening and Noor as the giver. “Noor heeft de poort opengezet” is absent from the source.
* **Combat.** 0.5B copied all three facts along with the English scene cue. 4B preserved the knockout and survival but turned Orm’s decision into ongoing action. Actor identities were correct for both.
* **Choice.** 0.5B repeated speaker dialogue up to the token limit. It preserved the payment purpose but left the in-world payer implicit. 4B asserted an attack and reversed the payment direction. No credit for the purpose of that different transaction.
* For Dutch, a transcript copy with a complete Dutch sentence got credit on the key, the mixed-language cue and the truncated dialogue did not. The 4B sentences were all fluent. Neither model reliably decided when to create a note. **FAIL** for unattended capture. Test targeted prompts and richer models with blinded human raters, confidence intervals, distractors and multiple detail settings before ranking.

### Placement inputs

`python3 lab/layers.py q4 q5 q6 q8 fp16 4b` recomputes [aligned GGUF file spans](layers.json) and embedded chat template hashes, after validating pinned files. The Q4 diagnostic has a 93,592,576-byte embedding and 144,643,072-byte output alongside its 24 blocks of 9,717,248–10,883,840 bytes. The 4B file has a 521,472,000-byte embedding and blocks of 60,479,488–73,747,200 bytes. Account for tied outputs and actual runtime duplication separately. For each stage augment block byte spans by that block’s KV, recurrent and scratch costs. Reserve non-block tensors on their assigned stages. An even split by layer count can overload the endpoint with a large embedding or output.

The 4B Q4_K_M 2048-context monolith reported 2603.5 MiB model, 64 MiB KV, 50.25 MiB recurrent and 20.26 MiB compute. Whole-browser PSS reached 4326 MiB during load and 3134 MiB after loading. Nine short prompts gave a median 6.34 prefill tok/s. At the same rate 120,000 tokens would take **5.26 hours**, before accounting for different batch behavior, rising attention costs, or extra workers. This extrapolation is not a measured long-context run. Median decode rate across the three notes was 3.55 tok/s.

## 4B capacity stress

[Admission](admission.json) • `node lab/run.mjs admission` allocates 131,072 slots and probes short generation. **PASS** for admission and generation, **PARTIAL** for recall. This test requires substantial free physical RAM. It used three local RPC workers, 2 threads per runtime, batch 256, microbatch 128, one slot and no context checkpoints. A 16 GiB cgroup was sufficient here. The diagnostic uses no physical network. The release creates extra pthread workers internally, with 18 workers visible in Playwright.

| MiB | Main CPU | RPC 1 | RPC 2 | RPC 3 |
|---|---:|---:|---:|---:|
|Model|497.31|732.22|713.77|1157.52|
|KV|0|1024|1536|1536|
|Recurrent|0|18.84|16.75|14.66|
|Compute|142.52|162.27|151.02|151.02|

The 3100.82 MiB aggregate model buffers exceed the monolith by the size of one embedding, consistent with tied output duplication. PSS after load was 8075 MiB, reaching at least 8471 MiB during load. The first 26-token prompt failed to elicit the code within 12 generated tokens. Extending the user message to 32 tokens with “Geef enkel de code.” returned exactly VELD-73. Both responses reported zero cached tokens despite requesting prompt caching. Full shared-prefix reuse on this recurrent configuration is unproven.

Use `node lab/run.mjs progress` for a 512-filler-token Qwen2.5 control. `node lab/run.mjs screen` sends the 4B configuration one actual prompt with 120,000 filler tokens after an early marker. The tokens are assembled by the model tokenizer, then converted to text. The chat template adds overhead. The stream requests `return_progress` and stores `prompt_progress` events. See [post-decode emission](https://github.com/ggml-org/llama.cpp/blob/08c00f2becc85024ef5cb4d705e402bf9a65b0a0/tools/server/server-context.cpp#L4821) and [serialization](https://github.com/ggml-org/llama.cpp/blob/08c00f2becc85024ef5cb4d705e402bf9a65b0a0/tools/server/server-task.cpp#L234). Counts include any prefix already in cache, so the control requires zero cache. Below 6.67 processed tokens/s after 512 positions, completing 120,000 in 5 hours at the observed rate is infeasible. Stop at this point or after 180 s wall clock plus up to 30 s for cooperative cancellation. These are screening thresholds, not a proof of long-term performance. `node lab/run.mjs marathon` removes this throughput cutoff and allows up to 24 h total for the full two-question probe. This optional endurance experiment can consume substantial CPU and power. It is not part of the default test suite.

### Realistic episode lengths

The optional pilot check implements the [historical CRD3 sizing protocol](https://github.com/sander-van-damme/hydra/tree/e9ed44318f97b095a4352b535125d9e78afc4cf7/benchmarks/crd3) independently. [CRD3](https://github.com/RevanthRameshkumar/CRD3/tree/7fd4515eea411f0f9c5d0a03a8b6b8b2da464e81) by [Rameshkumar & Bailey, ACL 2020](https://aclanthology.org/2020.acl-main.459/) draws on Critical Role, CRTranscript and Critical Role Wiki. The dataset declares [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Keep those terms and attribution with data. The local reader joins utterances, excludes annotations and speaker labels and collapses whitespace. Neither pilot is held out. These English examples are for sizing only.

```sh
for episode in C2E012 C1E114; do
  curl -fsSL "https://raw.githubusercontent.com/RevanthRameshkumar/CRD3/7fd4515eea411f0f9c5d0a03a8b6b8b2da464e81/data/cleaned%20data/$episode.json" -o "../models/$episode.json"
done
node lab/run.mjs progress
node lab/run.mjs screen
```

[corpus.mjs](corpus.mjs) verifies each optional fixture by SHA-256. The observed word, character and turn counts agreed with the two upstream pilot results. Token counts exclude instructions and formatting, and do not imply those positions have been prefilled.

## Background workload

[ASR control](asr.json) • **PASS** for real transcription, **FAIL** for live use on this host. With the LLM loaded and idle, the browser transcribed a 4.45-second Flite sentence with all words intact using Whisper Large V3 Turbo Q5_0, WASM CPU, two requested threads and greedy decoding. The call took 177.33 s excluding startup, RTF 39.85. It is a single short clip with large fixed costs, unsuitable for projecting longer-window throughput. The standalone command runs up to the per-page 12-minute watchdog. The short mixer interval in this control ends when the empty LLM request list completes.

The paired contention suite holds the 0.5B Q4_K_M model, four threads and three requests constant. It starts idle, then adds a real `createSpeechFusion` mixer with synthetic 200/400/600/800 Hz frames at 16/48/48/16 kHz, then adds one concurrent Whisper call in a separate worker on the same English clip. Mixing and ASR inputs are independent. The timer checks callback gaps relative to 20 ms while the three LLM requests are active. A gap above 40 ms indicates a scheduling delay, not necessarily a dropped microphone packet. A 60 s timer marks the ASR result PARTIAL if it has not returned by then. The worker remains active while LLM requests finish. The control checks the transcript separately. No GPU or live capture. A fresh Playwright page owns each set of workers. Closing the page terminates pending work.

**Why test two threads?** During the four-thread LLM plus two-thread Whisper run, Linux showed six runnable dedicated worker threads, five eligible vCPUs and a cgroup quota of four CPU equivalents. The [ggml CPU barrier](https://github.com/ggml-org/llama.cpp/blob/08c00f2becc85024ef5cb4d705e402bf9a65b0a0/ggml/src/ggml-cpu/ggml-cpu.c#L591-L617) spins on an atomic counter on the non-OpenMP path. Frequent barriers in decoding could amplify descheduling of just one participant. This is a plausible explanation to test by profiling. CPU counters alone cannot prove it. The follow-up reserves two CPU equivalents for the competing workload by requesting two LLM threads. It uses a 20 s ASR observation window and the same three LLM requests.

[Four-thread results](contention.json) · [Two-thread results](reserved.json) · n = 3 per condition, nearest-rank percentiles. **PASS** for matched generated text. Loaded ASR results are **PARTIAL**. The timers begin immediately before LLM work and include overlapping work. They are independent of when the caller inspects the results.

| LLM threads | Concurrent work | Median prefill / decode tok/s | Median / p95 wall s | Mixer gaps >40 ms | Worst gap ms |
|---:|---|---:|---:|---:|---:|
|4|None|50.18 / 30.79|1.38 / 1.96|—|—|
|4|Mixer|62.71 / 33.13|1.18 / 1.56|1 / 192|64.7|
|4|Mixer + Turbo|10.00 / 0.32|49.13 / 59.54|76 / 5839|231.2|
|2|None|42.32 / 12.55|2.29 / 2.61|—|—|
|2|Mixer + Turbo|26.53 / 12.53|2.94 / 3.82|5 / 454|75.5|

At four threads the loaded browser group spent 482.88 CPU seconds over 121.67 s wall time. Individual loaded decode rates ranged from 0.27 to 1.81 tok/s. At two threads the loaded group took 36.84 CPU seconds over 9.33 s. Both saturate the available quota, yet the latency distributions differ dramatically. A scheduler should compare **end-to-end loaded latency** and callback gaps alongside CPU usage. Screen two LLM threads first if two are already busy on a four-core device. The faster mixer-only trial may reflect warmup or noise. Fixed order, three requests and changing VM speed limit confidence in small differences. The loaded mixer p95 gaps at four and two threads were 31.7 and 38.0 ms respectively. The shorter follow-up has less exposure to rare stalls. None of these configurations qualifies the VM for live transcription.

## Precision screen

[Precision results](precision.json) • **PASS** for generation on all five Qwen2.5 0.5B Instruct GGUFs. Four CPU threads and 2048 slots. Each file was loaded once. Three matched trials followed by one independent key correction note. The 16-token story prefix was identical at every precision.

| Format | File MB | CPU model MiB | Loaded PSS increase MiB | Median prefill / decode tok/s | Median / p95 wall ms |
|---|---:|---:|---:|---:|---:|
|Q4_K_M|491|462.96|689|45.51 / 28.13|1549 / 1866|
|Q5_K_M|522|492.32|752|54.18 / 26.12|1427 / 1818|
|Q6_K|650|614.58|1009|84.37 / 27.60|1091 / 1484|
|Q8_0|676|638.74|1083|84.72 / 28.81|1068 / 1212|
|FP16|1266|1202.09|1471|12.76 / 7.13|5727 / 6020|

In this order Q6 and Q8 prefills were fastest. Fixed order and changing VM speed limit confidence. Prefer Q4 for inexpensive transport diagnostics and screen Q8 for prompt-heavy work if RAM permits. Repeat in randomized blocks before freezing a performance profile. Q5 and Q6 both explicitly denied that Thror received the silver key. Q8 and FP16 reduced the correction to a list of names. Q4 preserved the gift but copied a stale fact. Increasing precision did not make this diagnostic suitable for notes. A single adverse case does not show Q4 is generally more accurate.

## Populated context

[Progress control](progress.json) • **PASS** for code recall on Qwen2.5 after 512 filler tokens, 564 total prompt positions. The stream emitted 0, 128, 256, 384, 512 and 564 processed positions, matching the final timing record. At the 128 position callback, reported engine time was 2598 ms and client elapsed time 4621 ms. The callback can lag engine processing by a batch. For the control, `tps` uses client time. The 120K screen uses the engine time in each progress event to avoid incorrectly counting this lag as slower prefill. The independent wall deadline protects the client. A cancellation can take effect only at a subsequent worker boundary.

| CRD3 pilot | Words | Qwen2.5 tokenizer | Qwen3.5 tokenizer |
|---|---:|---:|---:|
|C2E012|39,716|52,783|52,651|
|C1E114|40,388|56,586|56,484|

These pilots alone exceed the 0.5B model’s trained context even without speaker labels or output allowance. A 128K budget offers room for a different speaking rate, Dutch tokenization, parallel session history and note generation. Validate actual application token counts separately.

[120K screen](screen.json) • **PARTIAL**. The 4B model accepted a **120,031-position** chat request with no cache. The last confirmed progress was **512 positions**, at 103.893 s engine time, or 4.93 tok/s. The screen cancelled on receiving this event at 152.53 s wall time. The abort then settled in 6.06 ms. The callback lag means more work may already have occurred. At the observed engine rate a 120,000-token prefill projects to **6.76 h**, exceeding a five-hour session even before reserving time for generation and other workloads. Full 120K population, continuation and recall remain unverified. For this host, screen rolling segments with a compact factual ledger and retrieval, then evaluate missed dependencies against long-context references.

[Growing prompt](recall.json) • **PASS** for retrieving the early marker on all four requests. **PARTIAL** for instruction following. The model was loaded with a 9216-token context. One sequence of requests gradually extends a synthetic Dutch story with repeated filler. The first question asks for the secret code. The second explicitly requests only the code. Each request sends the full text, including the identical prefix, for in-memory prefix reuse.

| Filler | Question | Total prompt | Reused | Fresh | Prefill s | First text s | Total s |
|---:|---|---:|---:|---:|---:|---:|---:|
|2048|Open|2098|0|2098|37.656|37.676|38.608|
|2048|Code only|2100|2085|15|0.595|0.668|0.963|
|8192|Open|8242|2085|6157|160.958|160.972|163.491|
|8192|Code only|8244|8229|15|1.984|2.193|4.590|

The final request returned “De geheime code is VELD-73.” This retrieves the fact but violates the code-only instruction. The earlier 2048-filler code-only request returned precisely “VELD-73”. The longest verified populated prompt here is **8244 tokens**. This demonstrates prefix reuse and the cost of extending a prompt. Repetitive filler is easier to distinguish from an isolated marker than ordinary conversation. Further validation needs realistic distractors and late corrections. Reordering the template or placing a changing question before the transcript could invalidate the reusable prefix.

## Following requested detail

Run `node lab/run.mjs detail` followed by `node lab/verify.mjs lab/detail.json`. [Fixture](detail.mjs) and [raw responses](detail.json). One new scene, two instructions with no tuning on that scene. Same 4B configuration as the local large suite. The compact response should include only the corrected transfer in at most ten words, one sentence and no location. The full response should include that transfer, the harbour, Bor's decision to ring the bell and tomorrow morning, in two sentences. A sleeping guard is unchanged. The food order, prior city and player name are irrelevant. Count a decision reported as a completed action as an error. Score requested facts and form separately.

| Requested | Actual | Assessment |
|---|---|---|
| Compact | Nox ontvangt de kaart in de haven. | 22.16 s. Seven words, correct recipient. Missing Sira, unwanted location. 0/1 complete facts. |
| Full | De kaart wordt in Gent overgedragen aan Nox bij de haven. De beslissing om de bel te luiden wordt genomen door Tom in de toren. | 28.95 s. Two sentences. Only the harbour passes, 1/4. The giver and time disappeared, Tom replaced Bor and Gent came from the previous session. |

**FAIL** for full compliance at both settings. Both responses met the sentence limit. Correcting Jef to Nox did not guarantee the rest of the relationship survived. These prompts are a separate probe and do not enter the paired scores.
