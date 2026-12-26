# Model storage evidence

The [adapter guide](../src/storage/README.md) contains the contract and rerun commands. This work continued from `dc2c15f`. The isolated static Vite harness follows [the earlier cache test fix](https://github.com/hydra-mesh/distributed-llm/commit/9ee4138d390b1e74a5769a871a3c604e4911d582) for a reload during [CI](https://github.com/hydra-mesh/distributed-llm/actions/runs/51872954486).

## Choosing a storage owner

Inspected [CacheManager](https://github.com/ngxson/wllama/blob/4.1.0/src/cache-manager.ts), [ModelManager](https://github.com/ngxson/wllama/blob/4.1.0/src/model-manager.ts), [OPFSBackend](https://github.com/ngxson/wllama/blob/4.1.0/src/storage/opfs.ts) and [worker reads](https://github.com/ngxson/wllama/blob/4.1.0/README-dev.md#async-file-read) in the installed wllama 4.1.0.

| Behavior | wllama 4.1.0 | [Legacy lab](../src/artifact.ts) | [Public store](../src/storage/index.ts) |
|---|---|---|---|
| Identity | URL-derived hash and basename, original URL in metadata. COS may use an available HF digest, otherwise OPFS | SHA-256 from lab manifest | SHA-256 of exact file, caller controls descriptive labels |
| Acquisition | Concurrent shards, strong ETag and range checks for resumable writes, bounded retries | Single verified fetch or local File | Explicit stream, range provider, Blob or File. No network policy. Interrupted import restarts from zero |
| Lookup and integrity | ModelManager groups conventional split GGUF URLs and sidecars. Validates number and sizes against metadata. Cache hits can skip hashing | Rehash each access | Fast metadata lookup, digest verification during import and by default at open. One lease per file |
| Cleanup | Per-entry and broad cache clear. No Hydra session lease | Whole lab directory or force refresh | Explicit per-digest exclusive removal |
| Initialization | Native cache File can enable a worker sync access handle | File | Borrowed Blob, supports worker transfer |

A native cache filename can include signed query parameters. Neither it nor a URL hash reliably identifies bytes. A trusted cache owner can map a borrowed Blob through `verifyBlob` to a digest and keep an external alias, without disclosing names. It must still coordinate deletion. Do not copy external cache data merely to make it visible to a storage adapter.

**Decision.** Use public OPFS and Web Locks to isolate lifecycle and integrity. wllama retains a fast path for its own cached files via a private WeakMap. Structured cloning across our runtime worker boundary loses that object identity. A future upstream extension could let a trusted runtime attach an origin-private read-only file reference inside the runtime worker while a storage lease is active. Recheck size and retain Blob fallback. Avoid depending on the private cache directory or modifying the WeakMap. Compare [wllama #300](https://github.com/ngxson/wllama/issues/300).

## Measured Qwen comparison

Linux VM, AMD EPYC 9V45, Playwright Chromium 161.0.8219.4, one CPU thread, WASM, 2,048 context and fixed synthetic completion capped at eight tokens. [Fixture](../src/models.json) Qwen2.5-0.5B-Instruct Q4_K_M at `9217f5db79a29953eb74d5343926648285ec7e67`, 491,400,032 bytes. Every trial started a fresh browser, downloaded the same file from loopback with HTTP caching disabled, reopened the file once, loaded it with the same wllama settings and generated text. No external model request. The [harness](storage-benchmark.mjs) compares output in memory and keeps only equality.

The [before run](storage-unbatched.json) reversed order on the second pass. Its public store prototype called write once per incoming chunk. The [follow-up](storage-batched.json) used `STORAGE_ONLY=1 node tests/storage-benchmark.mjs` to measure the final 1 MiB batching change twice. The follow-up independently checked equality within that pair. Plain `node tests/storage-benchmark.mjs` compares all three current paths.

| Path | Cold import s | Verified open s | Initialization s | Sampled peak PSS MiB |
|---|---:|---:|---:|---:|
| Native | 2.03 / 2.07 | 2.45 / 2.21 | 1.78 / 2.69 | 624 / 656 |
| Legacy lab | 4.28 / 4.21 | 2.40 / 2.06 | 3.58 / 2.58 | 519 / 533 |
| Before batching | 4.93 / 4.15 | 2.68 / 1.97 | 4.19 / 2.44 | 542 / 519 |
| Public, 1 MiB writes | 5.32 / 5.97 | 2.59 / 2.70 | 3.15 / 2.66 | 518 / 519 |

Batching **did not improve measured cold import time**. The store retains bounded staging for predictable write size and correct handling of arbitrary caller subarrays. A full input scan, staging copy and digest consume CPU. Reserve time for these steps and schedule large imports away from latency-sensitive foreground work.

Native import excludes an explicit SHA-256 pass. Native open alone cost 4.3 / 5.4 ms. Its verified-open column includes the separate digest check. Both Hydra paths hash during import and again on open. Timing includes shared-host variance, filesystem cache effects and cold WASM startup. Two samples per path cannot establish universal speed rankings. PSS covers readable browser process-tree mappings in Linux `smaps_rollup` at 100 ms intervals from just before import through generation. It can miss transient allocations and inaccessible processes. No GPU or OS file cache accounting. Runtime logs consistently reported 462.96 MiB model, 24 MiB KV, 9.82 MiB compute and 0.58 MiB output buffers.

## Regression and compatibility

**PASS** on Linux persistent Playwright Chromium 161.0.8219.4, Firefox 162.0.1 and WebKit 27.2 for [storage-browser.mjs](storage-browser.mjs), using 2,097,153 synthetic bytes. This is same-host tab and worker testing. Real Safari, phone quota limits, power loss and physical laptop sleep remain **UNTESTED**. Repeat the fixture on target devices and verify the same outcomes below. Private modes may disable persistence.

| Risk | Probe and expected result | Observed |
|---|---|---|
| Concurrent writes and [interruption](https://github.com/ngxson/wllama/issues/268) | Stop a tab during an unfinished import. A competing tab must reject open, import and delete, then recover with a range provider | PASS. BUSY, no ready partial file, full provider retry |
| Listing reads weights or fetches a runtime | Reject weight stream and arrayBuffer access during list/stat, check resource requests | PASS. Metadata only |
| Silent corruption | Same-size wrong content, broken metadata, missing file, failed replacement and abort | PASS. Typed integrity or cancellation errors, prior good bytes survived rejected writes |
| [Quota and eviction](https://webkit.org/blog/14403/updates-to-storage-policy/) | Inject quota errors before writing and while publishing metadata. Remove the physical file | PASS. QUOTA, incomplete entries detectable, re-import and removal work |
| Concurrent leases | Dedicated worker reads, shared ownership across tabs, tab closure and 64 modeled transitions with seed 547 | PASS. Deletion excluded during reads, zero final locks |
| Range boundaries and stalled feeds | [Node tests](storage.test.mjs), 2,048 cases at seed 17321 and 5,000 at seed 7441 against Node SHA-256 and typed-array slices. Compare rechunking and abort a stream with stalled cancel | PASS. Exact reads and cancellation. A temporary mutation from ≤ to < at EOF failed two tests |
| Backing buffer larger than view | One-byte final OPFS write from a 1 MiB subarray | FAIL before fix on WebKit 27.2. Four repeated runs wrote 3,145,728 bytes instead of 2,097,153. PASS with exact tail copy, post-commit size validation and regression checks |
| Adapter through inference | [Built package consumer](storage-consumer.mjs) streams Q4, opens via the storage contract, checks active lease, generates and removes | PASS on Chromium. 491,400,032 bytes and 8 generated tokens |
