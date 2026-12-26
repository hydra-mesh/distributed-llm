# Contiguous layers in browser workers

[Open the diagnostic](https://hydra-mesh.github.io/distributed-llm/stage/). This runs a real five-layer decoder with grouped-query attention and a tied embedding and output projection. Use it to test distribution and replay. It cannot evaluate Dutch note quality or predict large-model throughput.

## Run on laptops

1. On a coordinator choose **One local worker**, run 64 tokens and export JSON. Check the first sentence ends with “named Lily.” Repeat with **Two local workers**.
2. On two or three laptops open the page. Select **Create & copy** on one and share that invitation privately with the others. Click **Join room** on each. Default Trystero signalling uses public relays. Connection metadata can leave the LAN. For controlled testing supply a common WSS relay under **Signalling settings** and check **Host candidates only** on every laptop.
3. Wait until the coordinator lists all helpers. On this browser alone select **All room participants** and generate. The first caller owns each helper until disconnect. Only invite trusted users. Joining permits the coordinator to request inference with synthetic activations. Do not mix rooms with other applications.
4. Compare exported token IDs against the local run. Check the ownership groups and per-stage position counters in **Measurements**. Each block ID from zero to four should occur once. Browser order is coordinator first, then connected peers sorted by peer ID. The helper screen shows its layer range. Export omits invitation, peer IDs and relay address.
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
