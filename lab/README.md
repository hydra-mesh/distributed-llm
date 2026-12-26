# Single-host browser laboratory

**Scope.** These are synthetic inputs in real Chromium on a Linux VM, headless, four CPU equivalents and a 16 GiB cgroup. The host identifies as AMD EPYC 9V74. All model inference here uses CPU. The operating system, browser build, model SHA-256, runtime options, outputs and raw timings are in the JSON files. No user prompts, browser profiles or session state are read. Historical CRD3 inputs are excluded to avoid redistributing actual-play text.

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
```

For the contention experiment add the [Hydra mixer](https://github.com/hydra-mesh/audio-fusion/tree/d84f0a60a68864b7f4ca908f00c7d01c7d66b4c0), [Whisper configuration source](https://github.com/hydra-mesh/transcription/blob/5ec1fa488e31b4b4c26894417678a1a48c62a26a/bench/worker.js) and an FFmpeg build with Flite. The commands below assume the default model path and a fresh sibling directory.

```sh
git clone https://github.com/hydra-mesh/audio-fusion.git ../audio-fusion
git -C ../audio-fusion checkout d84f0a60a68864b7f4ca908f00c7d01c7d66b4c0
python3 lab/fetch.py whisper                    # 574 MB
npm install --prefix ../models @fugood/node-whisper-wasm@1.2.0-rc.3
ffmpeg -loglevel error -f lavfi -i "flite=text='The silver key is hidden in the castle. My friend will guard the bridge until dawn.':voice=slt" -ar 16000 -f f32le ../models/speech.pcm
node lab/run.mjs contention
```

The runner binds a temporary loopback HTTP server with COOP/COEP and an allowlist for runtime assets. It sends a local File through Playwright, passes it directly to wllama, uses the GGUF chat template and requests greedy generation. File startup excludes model download and hashing. Hashing before launch warms the OS cache. A new page and runtime are created per configuration. Multiple trials on that runtime use an identical 46-token prompt, 16 generated tokens, seed 42, prompt cache disabled. No first trial removed. Browser time to first nonempty string and total time include message handling. Prefill and decode rates come from llama.cpp timings. Nearest-rank p95 for three trials is the maximum. These short sequential samples do not establish thermal behavior or statistical significance.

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
