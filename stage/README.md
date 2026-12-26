# Contiguous layers in browser workers

[Open the diagnostic](https://hydra-mesh.github.io/distributed-llm/stage/). For the 24-layer Qwen benchmark follow the [Qwen room instructions](../src/bench/README.md#rooms). This page describes the default Stories260K benchmark. It runs a real five-layer decoder with grouped-query attention and a tied embedding and output projection. Use it to test distribution and replay. It cannot evaluate Dutch note quality or predict large-model throughput.

## Run on laptops

1. On a coordinator choose **One local worker**, run 64 tokens and export JSON. Check the first sentence ends with “named Lily.” Repeat with **Two local workers**.
2. On two or three laptops open the page. Select **Create & copy** on one and share that invitation privately with the others. Click **Join room** on each. Default Trystero signalling uses public relays. Connection metadata can leave the LAN. For controlled testing supply a common WSS relay under **Signalling settings** and check **Host candidates only** on every laptop.
3. Wait until the coordinator lists all helpers. On this browser alone select **All room participants** and generate. The first caller owns each helper until disconnect. Only invite trusted users. Joining permits the coordinator to request inference with synthetic activations. Do not mix rooms with other applications.
4. Compare token IDs in **Measurements** against the local run. Check the ownership groups and per-stage position counters in **Measurements**. Each block ID from zero to four should occur once. Browser order is coordinator first, then connected peers sorted by peer ID. The helper screen shows its layer range. Export omits generated text, token IDs, invitation, peer IDs and relay address.
5. For a capacity test set 800 KiB on all three devices. Single-device placement should fail before fetching weights. A three-way split fits. For recovery restore 2048 KiB, start 512 tokens, and close a helper browser during generation. The coordinator should finish with replay metrics. Click **Leave** when done. Record device models, OS, browser versions, connectivity and simultaneous workloads separately.

No external inference endpoint is involved. Only model and application assets may use HTTP caching. Worker termination releases references to KV and weights. GC timing and total memory retained by the browser remain unmeasured.

## Reproduce

From repository root after `npm ci` and `npx playwright install --with-deps chromium firefox webkit`:

```sh
node --test stage/fuzz.test.mjs
SEED=122 CASES=5000 node --test stage/fuzz.test.mjs
npm run build
npx vite preview --port 5184 --strictPort
# In another terminal
node stage/test.mjs http://localhost:5184/stage/ > chromium.json
ENGINE=firefox node stage/test.mjs http://localhost:5184/stage/ > firefox.json
ENGINE=webkit node stage/test.mjs http://localhost:5184/stage/ > webkit.json
```

Test launches separate browser processes, not tabs. It starts an ephemeral local Trystero WS relay and disables external ICE servers. Use the local preview for the full automation. A remote HTTPS page can block a localhost WS relay. Set `LOCAL=1` for worker-only tests, `REPEAT=1` for smoke or `REPEAT=100` for a longer run. Tests check narrow width (360 CSS px), placement limits, exact tokens and native-reference text, unique layer ownership and measured compute, activation counts, cancellation, restart, helper loss and continuity. The normal generation test starts with BOS ID 1 and takes 64 greedy steps.

## Ownership and memory

[split.mjs](split.mjs) gathers tensors from the model's original tensor-major FP32 file by layer. Every worker fetches and verifies only its assigned shards. The coordinator alone loads the output and embedding table and tokenizer. Each layer has 181,760 bytes of weights and two new 512 × 32 FP32 KV arrays (131,072 bytes total). KV for one more position uses 256 bytes per layer within that allocation. [model.ts](model.ts) implements RoPE, eight query heads paired to four KV heads, causal softmax, RMSNorm and SwiGLU. JS accumulates in double precision and rounds when storing FP32. Byte counts come from typed-array backing stores. Budget limits apply per run to these weights and KV alone.

| Browsers | Layers per endpoint | Weight + KV bytes, coordinator first |
|---|---|---|
| 1 | 5 | 1,695,488 |
| 2 | 3 / 2 | 1,069,824 / 625,664 |
| 3 | 2 / 2 / 1 | 756,992 / 625,664 / 312,832 |

Two local workers share the first row's total and incur extra worker overhead. The 6,227-byte tokenizer, decoded vocabulary, temporary arrays, structured clones, JS heaps and browser processes are excluded. Head and layer assets are fetched once per placement and may be HTTP-cached across runs. Recovery can transiently overlap with unreclaimed heaps. Keep extra headroom.

## Transport

[Pipeline](pipeline.ts) uses the pinned peer-network request API and one in-flight activation. Each worker checks a random 128-bit generation ID and consecutive uint32 position before applying its layers. The wire payload in each direction contains this 20-byte header plus 64 FP32 values (little-endian host). A helper call costs 552 application bytes and one synchronous dependency per token. For three browsers the coordinator forwards the first helper's output to the second. There is no pipeline overlap within one autoregressive stream. Direct chaining could eliminate that intermediate return leg. For width 4,096 the same pattern would cost 32,808 bytes per helper per token, an estimate. Larger prefill batches need chunking to respect the 128 KiB per-message limit.

A missing activation or failed request invalidates the run generation. The coordinator tries once to allocate the entire model locally, replays all committed IDs in RAM and checks every greedy decision before publishing the next token. No KV transfer. If the budget cannot accommodate full replay, setup fails, replay diverges or stats collection fails, the caller gets an error. Cancellation aborts the caller, signals pending RPCs and terminates local workers. Helpers terminate on completion, coordinator departure, replacement, leave or 30 seconds idle. A suspended tab may delay timers. Delayed or reordered step replies cannot advance the wrong lease. Trust is still required for correct numerical work.

## Model provenance and native cross-check

[karpathy/tinyllamas](https://huggingface.co/karpathy/tinyllamas/tree/0bd21da7698eaf29a0d7de3992de8a46ef624add/stories260K) declares [MIT](https://huggingface.co/karpathy/tinyllamas/blob/0bd21da7698eaf29a0d7de3992de8a46ef624add/README.md). [llama2.c](https://github.com/karpathy/llama2.c/blob/350e04fe35433e6d2941dce5a1f53308f87058eb/run.c) is the architecture and file-format reference. Its MIT notice is preserved in [weights/LICENSE](weights/LICENSE). The tokenizer is unchanged. Checkpoint shards omit precomputed rotary tables, which this decoder computes directly. Regenerate and verify the checked-in assets from repository root:

```sh
base=https://huggingface.co/karpathy/tinyllamas/resolve/0bd21da7698eaf29a0d7de3992de8a46ef624add/stories260K
curl -fL "$base/stories260K.bin" -o /tmp/stories.bin
curl -fL "$base/tok512.bin" -o /tmp/tok.bin
node stage/split.mjs /tmp/stories.bin /tmp/tok.bin
git diff --exit-code stage/weights stage/hashes.ts
git clone https://github.com/karpathy/llama2.c /tmp/llama2.c
git -C /tmp/llama2.c checkout 350e04fe35433e6d2941dce5a1f53308f87058eb
cc -O3 /tmp/llama2.c/run.c -lm -o /tmp/stories-ref
/tmp/stories-ref /tmp/stories.bin -z /tmp/tok.bin -t 0 -n 64
```

[split.mjs](split.mjs) checks both source SHA-256 values before writing. The native run matched the 64-token browser fixture as text, including the newline. Browser tests separately check all token IDs against the first local JS run. No claim of identical native logits.

## Observations

**PASS · same-host Chromium.** [Scheduled run](evidence/isolated.json) on Linux, AMD EPYC 9V74 guest, 4-core quota, 16 GiB cgroup, Playwright Chromium 161.0.8219.4. No other coordinated inference benchmark during this run. Built Vite preview, no artificial latency. Three 64-token trials in the order shown. Every run creates fresh workers. Only the first single-worker trial starts in a previously unused browser. HTTP caches may be warm in later trials. No calibration or dropped samples.

| Placement | Tokens/s median (range), including load | TTFT median ms | Median of trial p95 step ms | Successful activation bytes/token |
|---|---:|---:|---:|---:|
| One worker | 670.6 (491.7–724.8) | 37.5 | 2.6 | 0 |
| Two workers | 376.0 (53.1–551.9) | 59.3 | 4.0 | 0 |
| Two browsers | 223.6 (44.8–257.8) | 56.3 | 6.3 | 552 |
| Three browsers | 175.0 (61.0–220.2) | 56.6 | 10.3 | 1,104 |

The second two-worker trial had 90 ms p95 steps and the second two-browser trial spent 1,122 ms awaiting helper calls. Shared VM scheduling and GC are possible causes. There is no trace establishing either. TTFT starts before fetching weights and excludes room setup. Requests and bytes exclude setup, stats, failures, retries below the application and WebRTC framing. Per-step times include local worker messaging, model math, WebRTC and classification, excluding failed steps and replay. Handler compute times exclude the coordinator head. In the median-throughput three-browser trial the blocks spent 14.9, 13.3 and 11.1 ms computing across 365.7 ms elapsed, about 4%, 4% and 3% wall-time utilization. The coordinator waited 252.7 ms on the two RPCs per token across that run. Waiting includes remote compute. The host can run more simultaneous work, but this serial request cannot use that parallelism.

**PASS · guarded capacity only.** Fitting the 800 KiB limit on three devices and rejecting local placement demonstrates the resource contract for tracked arrays. No device actually exhausted physical memory. **UNTESTED** on physical LAN, with heterogeneous GPUs, or with a useful Dutch model on this decoder.

**PASS · one scripted recovery per Chromium suite.** [Initial dev run](evidence/initial-dev.json) took 10.28 seconds overall when a helper browser was closed. Shortening the activation timeout from 10 s to 2 s and watching peer departure reduced the stalled step to 2,004 ms in the scheduled run. After six committed tokens, fallback took another 41 ms from observing the failure to producing the next token, with exactly 64 matching final IDs. This is a lower bound on practical recovery complexity for a tiny prefix. The [concurrent run](evidence/chromium.json) includes competing machine activity and is a functional cross-check only. Both sets precede a WebKit-specific worker URL cache fix.

**PARTIAL · other Playwright engines.** [Firefox](evidence/firefox.json) passed local one- and two-worker generation. Two-browser discovery hit the 20 s limit, including [a test-only loopback retry](evidence/firefox-retry.json) with `LOOPBACK=1 ENGINE=firefox REPEAT=1`. [WebKit](evidence/webkit-missing-libs.json) first needed liblzo2 and libGLESv2. With the shared libraries installed, [its second worker load](evidence/webkit.json) failed under COEP. A controlled two-token test reproduced “Worker load was blocked by Cross-Origin-Embedder-Policy” on reusing the URL. Adding a fresh query to the worker URL fixed [both local placements](evidence/webkit-retry.json), but two-browser discovery timed out. Use `LOCAL=1` to qualify workers separately. A [candidate probe](evidence/ice.txt) via `node stage/ice.mjs` found host candidates in Chromium and WebKit and a null type in Firefox. That does not establish a working route. The cause of discovery failure is unresolved. No claim about desktop Safari or other networks.

## File and control traffic

Reproduce the two-browser contention experiment from the root with `node stage/interference.mjs > interference.json`. This opens a local Vite development server and Trystero relay, with separate Chromium processes and host-only ICE. It uses the same pinned peer-network connection for activations, control and file sharing. No external signalling or inference.

The coordinator runs 192 greedy tokens per inference sample. The test checks exact IDs across conditions, 105,984 activation bytes and zero recovery. It also checks that a verified 16 MiB transfer actually progresses between the first and last emitted token. Synthetic zero-filled buffers are generated on demand, delivered over WebRTC, checked in order and discarded by the receiver. Both sides hash the file through peer-network. No SSD I/O. The control client echoes increasing JSON integers with at most one outstanding request, aiming for a start every 20 ms while generation runs. A control-only trial lasts one second. A slow reply delays the next request, so percentiles omit time spent waiting for the next send slot.

| Mode | Work |
|---|---|
| idle | Two-browser split inference alone |
| control | Control RPC alone |
| split | Inference + control |
| shared | Inference + control + file |
| paced | Same, waiting 8 ms at each file progress callback (including zero and the last chunk) |

Default `REPEAT=3` alternates forward and reverse order across rounds. No discarded warmup. The `step` and `control` arrays are [sample count, median ms, p95 ms] using nearest rank. Raw values are retained in `intervals` (inter-token gaps after first output) and `controlMs` (complete echo calls). File Mbps includes setup, pacing and digest verification. Full file completion can outlast generation. `lastAcked - firstAcked` is file payload confirmed during decode.

**PASS · same-host interference.** [Raw data](evidence/interference.json), same machine and Chromium as above. Summarize with `node stage/summarize.mjs stage/evidence/interference.json`. Values are medians of three trials per mode. Throughput includes model setup and final stats collection, excluding room setup. [Final built-app smoke](evidence/final-smoke.json) independently reconfirmed all placements and recovery.

| Mode | tokens/s | Gap p95 ms | Control p95 ms | File Mbps | File MiB confirmed during decode |
|---|---:|---:|---:|---:|---:|
| idle | 386.51 | 4.39 | — | — | — |
| control | — | — | 3.46 | — | — |
| split | 413.31 | 2.73 | 8.40 | — | — |
| shared | 194.65 | 8.56 | 8.01 | 148.32 | 15.50 |
| paced | 130.04 | 8.58 | 123.06 | 48.57 | 7.00 |

The unpaced transfer roughly halved median generation throughput relative to inference alone. Even on this host the transfer consumes CPU for copying, hashing and WebRTC. The experiment cannot isolate those costs. Fixed sleeps reduced file throughput and failed to reliably protect latency. Noise is large. One **control-only** trial had p95 196 ms. The apparent difference between idle and split is inconclusive. Keep model downloads outside live generation when possible, monitor both control and activation delays during overlap, and repeat on physical LAN before choosing a pacing policy.

### Controlled network follow-up

With the peer-network harness preference disabling Firefox host address obfuscation, [the same Firefox build completed the full test](evidence/firefox-numeric.json) including 3→1 recovery. Use `NUMERIC_ICE=1 REPEAT=1 ENGINE=firefox node tests/rooms.mjs` after building. macOS Intel Chromium needed a similar test flag after two discovery timeouts. Neither option is applied to visitors. Avoid disclosing raw addresses. [Live Pages Chromium](../tests/results/pages-room.json) used ordinary host candidates with a local WS relay on the test computer. This verifies the deployed client and same-host data path. Default public signalling across physical laptops remains unqualified.
