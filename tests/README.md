# Reproduction and laptop protocol

## Start with the website

[Open the inference bench](https://hydra-mesh.github.io/distributed-llm/) in a fresh foreground tab. It may reload once to enable isolation. Record OS, browser and version, power mode, battery, approximate free memory, wired/Wi-Fi and which workloads share each device. Avoid serial numbers or names. A working browser test does not imply a supported production platform.

1. Choose Qwen2.5 0.5B Q4_K_M, CPU, one thread, 2048 tokens and three trials. The 491,400,032-byte model downloads **only** after Start, or select the exact local file under Model source. Remove the selected cached model first for a fresh download. See the [suite guide](../src/bench/README.md). The test sentence is synthetic. A correct note names Mira as giver, Daan as recipient and the gate as still closed.
2. Repeat with the file picker empty and the model cached. Confirm **OPFS** in Source. Initialization runs once per batch. Only the first trial pays that cost. readMs includes verification, and on a miss also network and writing. initMs covers engine load. firstMs measures time to first nonempty text after starting the request. totalMs excludes loading. llama.cpp reports token counts, prompt reuse and rates in timings. Compare like-for-like counts. Batch percentiles use nearest rank. JSON keeps all rows while the table shows the last 100. PASS on this screen means visible generation, not a graded Dutch answer.
3. Sweep two and four threads if available. Repeat with explicit GPU offload only where enabled. Check allocated buffers in the JSON and independently inspect OS GPU utilization, adapter identity and browser diagnostics. A requested layer count, a reported adapter or a shader test cannot establish accelerated LLM operators. Automatic delegates adapter checks and fallback to the local public API. The UI disables explicit GPU on known software adapters. A failed initialization is reported, so try explicit CPU before attributing the failure to the model.
4. Only raise budgets after confirming available headroom. The guard adds artifact size, a 896 MiB allowance (2560 MiB for 4B) and f16 KV. This is a conservative screening heuristic for these experiments, with no OS memory limit enforcement. Avoid swapping. The 4B file needs 2.74 GB storage. The 128K setting uses three additional local CPU RPC workers and needs about 9 GiB budget, plus headroom for the OS and other applications. Use a short prompt first. Selecting context length allocates capacity. See the [long-session harness](../lab/README.md) for filled prompts.
5. Increase Trials for sustained runs. Begin with ten minutes, compare early and late medians, then run enough batches to cover a four-to-five-hour session. Keep the tab awake. Cancel mid-run, verify controls return, then rerun the same configuration. Completed batches release the engine. Clear model cache separately if desired. Save JSON before navigating away. Share only synthetic benchmark results and the conditions above, never a room invitation.
6. For WebRTC use the [story protocol](../stage/README.md). Run each laptop alone, then two and three laptops with each taking a turn coordinating. Compare exact IDs, per-stage allocations, decode rate, p95 and disconnect recovery against the fastest solo device. Repeat with other work active. Test sleep and Wi-Fi loss during decode, and distinguish a successful local rebuild from continued distributed operation. The public room now also supports the [restricted Qwen stage test](../src/bench/README.md#rooms). Raw backend RPC stays on loopback.

## Automation

Run from the root with Node 24 and the lockfile. Use `npx playwright install --with-deps chromium firefox webkit` on a clean CI host. Avoid concurrent performance suites.

```sh
npm ci
npm run lint
npm test
SEED=123 CASES=10000 RPC_CASES=2000 npm test
node tests/scenarios.mjs
npm run build
node tests/browser.mjs
node tests/bench.mjs
node tests/cache.mjs
REPEAT=1 node tests/rooms.mjs
node tests/gpu.mjs
```

The layout and integrity suite uses the built site, fresh temporary profiles, 1280, 375 and 320 CSS pixels, model changes, an inadequate budget and two invalid loads. Set SHOTS=1 on Linux for screenshots under /tmp. The cache suite uses a 262145-byte fixture and verifies recovery after corrupt replacement. The GPU diagnostic uses a separate software-enabled process and a simple compute/readback test. It is not a GPU throughput benchmark. For the optional live smoke run, which downloads 491 MB, use the following.

```sh
URL=https://hydra-mesh.github.io/distributed-llm/ BROWSERS=chromium DOWNLOAD=1 REPEAT=2 OUT=/tmp/bench.json node tests/browser.mjs
```

Set MODEL to an absolute path for the exact Q4 file instead of DOWNLOAD. Use BROWSERS=chromium GPU=1 on a supported adapter. Use tests/gpu.mjs for the software diagnostic. To rerun local WebRTC discovery with the [peer-network harness settings](https://github.com/hydra-mesh/peer-network/blob/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e/tests/browser-fixture.mjs) set NUMERIC_ICE=1 in the isolated test. This changes browser flags only during tests. Never publish host candidates.

## Network contract

At [f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e/src), protocol.ts checks **131072 body bytes** for both JSON UTF-8 and binary. The installed internal validator is tested on both sides of that boundary. Inference uses only the public Room API. The current outgoing application queue rejects with busy above 64 actions or 2 MiB. File chunks are separately limited to 256 KiB and a file to 8 GiB. Split larger GGUFs into independently verified parts. Room.send acknowledges submission. Use request with a 1–60000 ms deadline for results. A timeout or cancelled request can already have changed remote state. The room tries to cancel the handler, and indeterminate delivery requires a fenced retry. Do not rely on global callback ordering across topics, peers or pending asynchronous handlers. Both inference harnesses serialize dependent work and check sequence or position.

Proposed peer-network extensions, after physical tests, are per-priority bounded queue reservations for control vs bulk, per-peer buffered bytes and drain notifications, acknowledgement and retransmit counters, explicit advertised negotiated body limits, and resumable range transfers under an artifact digest. Keep layer commands, model version, epochs, replay policy and tensor checks in distributed-llm.

## Web evidence

The [deployed app export](results/pages-trials.json) includes **two intentional FAIL records** for corrupt file probes followed by successful network and OPFS trials. A fresh Playwright Chromium 161 session on Linux tested [46675f1](https://github.com/hydra-mesh/distributed-llm/commit/46675f1) via HTTPS. Isolation was active. Read and verify took 41.62 s then 3.36 s, engine initialization 3.73 s then 2.65 s. Single samples with other light checks overlapping. Do not rank devices from them. The 40-token completions matched. The test inspected the exported JSON and cancelled a subsequent run. [Range probe](results/range.json) was a separate retrieval with `node tests/range.mjs`. [Software adapter trial](results/software.json) has the same two corruption probes followed by PARTIAL for offload. Only CPU allocations were established.

[Cache integrity](results/cache.jsonl) used fresh temporary persistent Playwright profiles, required for OPFS on this WebKit environment. An ephemeral WebKit context failed with UnknownError. A corrupted cold replacement left the old object readable in all three engines. Two network calls and two cache opens per profile. No permanent test profile is needed. The service worker only sets isolation headers, it does not cache application code for offline refresh.

## Repeatability and endurance

Use `MODEL=/absolute/path/to/q4.gguf TRIALS=30 node tests/soak.mjs` after building on Linux, followed by `REPEAT=30 node tests/rooms.mjs`. Alternatively trigger **Bounded CPU endurance** in Actions. The synthetic local test starts one worker group, submits a fixed Dutch correction repeatedly with cache_prompt disabled, compares each answer to the first, and observes browser PSS at trial boundaries. This is a stability check, not a reference for accuracy. The three-browser test repeatedly rebuilds layer owners, checks exact tokens, then performs cancellation and injected owner loss. Keep the two suites sequential. Each trial includes reporting overhead. Thirty trials cannot represent hours of thermal throttling or background tab suspension.

[Hosted run](https://github.com/hydra-mesh/distributed-llm/actions/runs/51872955220) on Linux completed [30 identical outputs](results/soak.json) with median 18.48 decode tok/s. Sampled PSS was 795 MiB after trial one, 800 after trial thirty, 801 one second after release and 108 after page closure. [Stage log extract](results/repeated-rooms.json) records rounded throughput and application bytes from each log line. Modes 1 and 2 use local workers, room uses independent browsers. All 120 comparisons, cancellation and a further injected-loss run passed. Median tok/s in order were 1019, 899, 568 and 392. Different CPU and runner from the local measurements.
