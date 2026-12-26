# Private ggml RPC laboratory

**PASS for correctness in same-host Chromium.** Three independent browsers computed a single Qwen2.5 answer over Hydra peer-network. For this model, keep the output projection with the sampler. That reduced traffic by **56×** in the two-browser trial. None of the distributed modes beat one local engine.

**Do not expose this lab on Pages, an open network or a sensitive machine.** Upstream [explicitly warns against this](https://github.com/ggml-org/llama.cpp/blob/08c00f2becc85024ef5cb4d705e402bf9a65b0a0/tools/rpc/README.md). ggml RPC lets a client send backend commands including memory operations. A private room authenticates a peer but cannot validate those commands. Use disposable profiles and trusted code and artifacts. No public rendezvous or external STUN is needed by these tests.

## Reproduce

From repository root, use Node 24, the root lock and a spare Linux host with at least 8 GiB available. Keep Chromium foreground scheduling available and run serially. Only the model and software fetches need internet access.

```sh
npm ci
npx playwright install chromium
mkdir -p /tmp/hydra-measure
curl -fL "$(node -p "require('./src/models.json').find(m=>m.sha.startsWith('74a4da8c')).url")" -o /tmp/hydra-measure/q4.gguf
echo '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  /tmp/hydra-measure/q4.gguf' | sha256sum -c - || exit 1
for mode in alone local remote split trio; do
  node rpc/measure.mjs /tmp/hydra-measure/q4.gguf "$mode" 3 > "/tmp/hydra-measure/$mode.json" || exit 1
done
node rpc/analyze.mjs /tmp/hydra-measure
RPC_SEED=915 RPC_CASES=500 node --test rpc/bridge.test.mjs
```

[measure.mjs](measure.mjs) binds Vite and a temporary Trystero signalling relay to loopback. Each device launches a new browser process. The harness passes fresh random room credentials and one random topic per link directly to Playwright pages. COOP same-origin + COEP require-corp enable shared memory. No public service worker is involved. Keep the fixture off public servers. Stop the run to discard session state. The watchdog closes browsers after 240 s. Use a fresh invocation after any error.

## What was measured

[Raw runs](results/) and [summary](results/summary.json) use headless Chromium 161.0.8219.4 on Linux AMD EPYC 9V74, a shared VM limited to 4 CPU cores and 16 GiB. Three consecutive requests per load, 19-token prompt, 16 predicted tokens each, seed 42, greedy, context 512, CPU 2 threads per instance. First request prefills, subsequent requests reuse 18 prompt tokens. No warmup discarded. One cold engine load per mode. Load starts after reading the 491,400,032-byte GGUF into a Blob and setting up any remote servers and connections. It includes local worker creation, GGUF processing and remote weight transfer. No inference service. Qwen/Qwen2.5-0.5B-Instruct-GGUF revision 9217f5db79a29953eb74d5343926648285ec7e67, Q4_K_M. WASM SHA-256 `4479bbad00e1d88b434c846313ceac3e47b4fb96107e691546e78ea3d99f62f5`.

| Placement | Browsers | Load s | First piece ms, cold prompt | Median runtime decode tok/s | Interior interval p50 / p95 ms | ggml bytes / step | Frames p50 / p95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| alone, no RPC | 1 | 2.12 | 704 | 19.18 | 45 / 69 | 0 | 0 |
| local, one local RPC | 1 | 3.41 | 908 | 15.91 | 59 / 76 | 0 | 0 |
| remote, all blocks + projection away | 2 | 26.64 | 1355 | 9.66 | 94 / 207 | 615,436 | 8 / 9 |
| split, host retains projection | 2 | 14.07 | 816 | 13.33 | 61 / 107 | 10,958 | 3 / 3 |
| trio, two remote stages + host | 3 | 18.88 | 1446 | 12.31 | 65 / 104 | 21,916 | 6 / 7 |

**Interpretation.** Exact equality of 48 streamed text pieces per mode, including whitespace, and equal predicted counts. The answer starts “Here are the numbers from 1 to 10” and cuts off after 2 at the token cap. No logit or ID equivalence claim. Responses and timings are stored per request. Shared-host noise and a short sequence preclude a speed ranking on physical devices. Trio is primarily a functionality check. No capacity ceiling was reached.

**Counters.** Each entry is cumulative. The first stream callback already includes extra evaluation, the last piece and completion marker add zero network bytes. [analyze.mjs](analyze.mjs) takes 14 inner differences per request, 42 per placement, nearest-rank percentiles. Traffic counts both directions across inter-browser links only. It excludes the 12-byte envelope, acknowledgement encoding, peer-network, SCTP, DTLS, ICE and retransmits. Each data frame incurs one application request/acknowledgement. Directions may overlap. The frame count is not the critical-path RTT count. requestMs includes queueing and ring waits. The parser sums full logical ggml command sizes and checks them against transmitted bytes.

**Bottleneck.** With the head remote each decode returns 151,936 × 4-byte logits plus an 8-byte length (607,752 bytes). With the head local a 896 × 4-byte residual plus length costs 3,592 bytes. Client-to-worker traffic also drops from 7,684 to 7,366 bytes. At 10 tokens/s the former placement needs at least 49.2 Mbit/s combined payload goodput vs 0.88 Mbit/s for split. Initial transfer still costs 395.59 MB vs 137.82 MB. Trio sends 180.96 MB at load. Weight placement, graph construction and the first prompt are separate from steady-state transfer.

### Ownership and memory

llama.cpp reports allocations in MiB. Groups show **weights / KV / compute**. The client also holds its output buffer (2.32 MiB), source Blob and a 32 MiB + 64 byte channel per RPC endpoint. A remote server has its own channel. These are buffer allocations, not resident memory or entire WASM heaps.

| Placement | Client CPU | Remote first | Remote second | Client RPC |
|---|---|---|---|---|
| remote | 89.26 / 0 / 7.53 | 373.71 / 6 / 36.02 | — | — |
| split | 89.26 / 0 / 19.60 | 129.37 / 3.25 / 58.59 | — | 244.33 / 2.75 / 42.82 |
| trio | 89.26 / 0 / 19.60 | 90.08 / 2.25 / 58.59 | 78.59 / 2 / 42.82 | 205.04 / 1.75 / 42.82 |

Ports in buffer logs identify endpoints. 5002 and 5003 are remote, 5001 is local. The log label “GPU” means offload in this path. All servers explicitly use CPU. Qwen2 has 24 identical attention blocks, 2 KV heads × 64 dimensions × 2 (K, V) × 2 bytes × 512 positions = 0.25 MiB per block. The measured KV allocations imply contiguous 13+11 and 9+8+7 blocks in RPC device order. The projection is the 25th offloadable layer. This inference is corroborated by the width of the return tensors, separate weights, and command counters 10 and 16 (compute and recompute) on each link. The server receives zero GGUF files.

## Implementation and limits

See [technology comparison and source walk](TECHNOLOGY.md). [experiment.mjs](experiment.mjs) overrides a **private** wllama 4.1.0 JavaScript method, leaving the published WASM unchanged. To ship this capability, first seek an upstream channel factory and independent server lifecycle API. Retain the stock path for local inference. Avoid an engine fork until a measured blocker requires one.

[bridge.mjs](bridge.mjs) splits each shared ring pair across the wire. The consumer waits with Atomics.waitAsync, copies the contiguous portion into a dedicated frame and waits for admission into the opposite ring. Frames use big-endian uint32 operation, connection and sequence followed by at most 131,060 payload bytes. OPEN is acknowledged after server acceptance. CLOSE invalidates that connection. Counters wrap using signed 32-bit subtraction. A sequence gap, duplicate or wrong connection poisons the current link. Avoid speculative retries since a timed-out request may already have executed. One outstanding request per direction bounds buffering. Copies occur at both WASM boundaries, both rings and in transport serialization. There is no durable checkpoint.

**PARTIAL for failure handling.** Requests time out in 30 s. Stopping sets FAILED and wakes waiters. An idle disconnected peer may only be detected by the next operation or outer watchdog. A server blocked in accept needs worker termination. No automatic replay, safe graph validation, arbitrary peer support, seamless failover, heterogeneous devices, GPU execution, cross-host throughput or sustained stability is established here. An application should replace the whole session under a new lease and replay confirmed in-memory input. See the separate stage experiment for recovery trials.

[Short external deadlines](results/deadlines.json) also interrupted two smoke checks before output. In particular a 29-second limit was insufficient on one additional split launch after adding trio mode. The reported measurements used the harness deadlines. A single observed load time is a poor timeout budget.

## Worker loss and local rebuild

[Observed recovery](results/recovery.json) • **PASS** for one synthetic crash, Chromium 161 on the Linux lab host. Reproduce with the Q4 file from the commands above.

```sh
RECOVER=1 node rpc/measure.mjs /tmp/hydra-measure/q4.gguf split 1
```

[Recovery supervisor](recovery.mjs) closes the remote browser after four nonempty output pieces. It pauses the cursor, waits for generation to settle or a two-second watchdog to expire, and discards the client page. A replacement page in the surviving browser fetches the same local model, loads a solo engine and replays the fixed public prompt from the beginning. It checks all four committed pieces before accepting further output, verifies the entire result against the solo fixture and rejects an old lease. The coordinator must have the memory and weights to run alone.

The browser closed in 34 ms. The two-second watchdog fired at 2009 ms. The first valid new piece arrived 6850 ms after injection and the entire response at 7254 ms. Model initialization accounted for 2826 ms. These are one-time wall measurements. Zero late pieces observed. This is a deliberately injected failure known to a Playwright supervisor. Production would need its own independent progress deadline, retained inputs, state authority and bounded recovery policy. Replay cost grows with populated history. No private session or KV was written and no live migration was tested.

## Hybrid model follow-up

With the pinned [Qwen3.5 4B Q4](../lab/models.json), run `python3 lab/fetch.py 4b` then `node rpc/measure.mjs ../models/4b.gguf alone 2` and repeat with `split 2`. Allow 480 s each. This case uses a verified local file, two threads, 512 context, one sequence, batch 256, microbatch 128, thinking and prompt caching off. Compare the archived [solo](results/hybrid-alone.json) and [split](results/hybrid-split.json) with `node rpc/hybrid.mjs`.

Both requests in each mode returned “Daan heeft de sleutel.” after a correction. The two owners each had 8 MiB KV plus 23.03 and 27.22 MiB recurrent buffers. Total weight allocations were 497.31 + 1484.92 + 1118.59 MiB. The split cost 1,177,763,164 measured bytes at load. Each request had a large initial interval between text callbacks (447,205 or 437,386 bytes), then four interior intervals at 24,282 bytes each. Callback boundaries may span multiple operations. Do not equate that steady interval with average wire bytes per token. This short transfer check cannot establish general quality or equivalence on long sequences.
