# Local inference qualification

[API and resource lifetimes](../src/local/README.md) · [browser driver](local-browser.mjs) · [machine-readable runs](local-results.jsonl).

**Scope.** Same-host Linux VM, four CPU equivalents, 16 GiB cgroup. Headless Playwright browsers,
COOP and COEP, Vite production build at `/local/`. The CPU runs use wllama 4.1.0,
llama.cpp `b13358-08c00f2` and [Qwen2.5 0.5B Instruct Q4_K_M](../lab/models.json)
at revision `9217f5db79a29953eb74d5343926648285ec7e67`. Each invocation checks SHA-256
before launch, warming OS file caches. See [prior comparison data](../lab/README.md)
for additional model quantizations, 4B, memory occupancy, Whisper and audio tests.
Those historical rows use the earlier harness.

## Reproduce

Run after `npm ci` with Node 24. On Linux the browser installation may need system packages.
Use `MODEL` for the file path and `LOCAL_MODEL` for a different key in the pinned manifest.
The assertions target Qwen2.5. Run one command at a time for latency checks.

```sh
LOCAL_SEED=8128 LOCAL_CASES=25000 node --test tests/local.test.mjs
npx playwright install --with-deps chromium firefox webkit
python3 lab/fetch.py q4
FAILOVER=1 node tests/local-browser.mjs chromium firefox webkit
THREADS=1 BACKEND=auto node tests/local-browser.mjs
WORKERS=2 RECALL='[1,2]' node tests/local-browser.mjs
KV=q8_0 node tests/local-browser.mjs
KV=q4_0 node tests/local-browser.mjs
THREADS=4 CTX=9216 RECALL='[73,293]' node tests/local-browser.mjs
```

Optional longer run with 30 warm replays and a marker near the start of about
16K tokens, `REPEAT=30 THREADS=4 CTX=17408 RECALL='[73,293,585]' node tests/local-browser.mjs`.
Repetitions reuse the same volatile session. Use the [prior memory sweep](../lab/memory.json)
for allocated 32K–128K buffers. Extending Qwen2.5 beyond 32K exceeds training context.
Populated 128K remains unqualified.

## Correctness criteria

| Risk | Probe and expected result | Evidence |
|---|---|---|
| Invalid JavaScript input | Reject malformed fields with `INVALID`, retain zero seed and false cache. | PASS, 25,000 seeded iterations. |
| Old worker callback | Cancel A, start B, deliver stale output and error from A. Only B succeeds. | PASS, deterministic simulation. Mutating the generation comparison to always true in a temporary copy caused this test to fail with `RUNTIME`. |
| Worker or shard failure | Fail after one lease, simulate hang, worker crash or channel throw. Return to zero leases. | PASS, injected faults in [unit tests](local.test.mjs). |
| Slow consumer and spike | Reject ten simultaneous attempts with `BUSY`. Preserve exact concatenation after delayed reads. | PASS, simulated worker. |
| Repeated worker startup | Cancel at 50 ms, then load successfully. | PASS. First WebKit run failed startup with a reused worker URL. A per-load query value fixed it, matching [the earlier Pages fix](https://github.com/hydra-mesh/distributed-llm/commit/69097abc0d7bd55911db055c1c8fbbeb035e5e99). |
| Generation and replay | Cancel after first text, replay full prompt, match the initial greedy answer. | PASS, three engines. No cross-engine text comparison. |
| Capacity | Reject excessive prompt and a request exceeding allowance by one token. Generate identical text after overflow with cache disabled. | PASS, three engines. |
| GPU | Verify requested acceleration from an adapter, positive WebGPU model allocation and offload logs. | BLOCKED for physical GPU. [Firefox synchronization](https://github.com/ngxson/wllama/issues/296) and [large-model responsiveness](https://github.com/ngxson/wllama/issues/249) need laptop tests. |

## Browser measurements

Cold here means the first request after loading the verified file. The synthetic user message
takes 72 tokens including template, with 16 predicted tokens. All warm replays reused 71
positions. Single observations with two threads, 2048 context and FP16 KV per engine.
These short runs establish functionality. Browser rankings need repeated measurements.

| Browser | Init ms | First text ms | Prefill tok/s | Decode tok/s | Warm first text ms | Cancel ms |
|---|---:|---:|---:|---:|---:|---:|
| Chromium 161.0.8219.4 | 3693 | 1892 | 42.7 | 19.9 | 124 | 50.5 |
| Firefox 162.0.1 | 4278 | 1722 | 43.7 | 28.5 | 126 | 57.0 |
| Playwright WebKit 27.2 | 3275 | 1813 | 42.8 | 17.3 | 170 | 39.1 |

Each reported **462.96 MiB model**, **24 MiB KV**, 9.82 MiB compute and 0.58 MiB
output buffers. These are selected allocations, excluding browser and runtime overhead.
Release time measures API completion. Browser process reclamation can lag substantially.
A separate Chromium run with two additional local RPC instances split the KV
into 13 and 11 MiB and the model across 89.26, 129.37 and 244.33 MiB.
It decoded at 23.8 tok/s on the first request. Extra thread pools confound that comparison.
One-thread automatic selection without an adapter reported CPU and 16.5 tok/s.

The initial browser and worker variants preceded the final extension of startup
cancellation to worker URL resolution. The inference settings and model stayed fixed.

## Populated context

**PARTIAL for recall.** A synthetic marker near the beginning precedes repeated Dutch
filler in the [same formulation as phase 1](../lab/experiment.js). Here each step adds
whole sentences and the output limit is 24. Chromium, four CPU threads, 9216 positions,
FP16 KV. The separate distributed debugging process overlapped part of the run.
Use this for functionality only.

| Prompt tokens | Reused | First text ms | Contains marker within 24 tokens | Exact after trimming |
|---:|---:|---:|---|---|
| 2094 | 24 | 44206 | No | No |
| 2096 | 2081 | 941 | Yes | Yes |
| 8254 | 2081 | 156793 | No | No |
| 8256 | 8241 | 2333 | Yes | No |

At both lengths the second question explicitly asked for the code alone.
The runtime reused a long prefix in both cases. This probe cannot establish reliable
session memory. The incorrect 2K and 8K responses also caution against assuming a
successful phase 1 recall transfers to another prompt length or generation allowance.

## Optional Qwen3.5 4B smoke

Run [Local Qwen3.5 4B smoke](../.github/workflows/local-large.yml) on demand, or
`python3 lab/fetch.py 4b` followed by
`LOCAL_MODEL=4b THREADS=4 node tests/local-browser.mjs chromium`.
This requires a 2.74 GB download. The script verifies the digest, checks startup
cancellation, asserts the loaded architecture and layer count, requests two short
Dutch completions, verifies token accounting and checks disposal. It records
replay equality and recipient mentions as diagnostics. Recurrent models can report
zero reused tokens. No raw text is exported. This mode skips the dense-model
overflow, long recall and failover suites.
