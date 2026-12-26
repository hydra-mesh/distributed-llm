# Inference bench

[Open the public benchmark](https://hydra-mesh.github.io/distributed-llm/) or run `npm run build:site` and `npx vite preview`. The app uses the public local, storage and distributed entry points from this checkout. The older [engine](../engine.ts) and [artifact](../artifact.ts) remain research references.

**Start small.** Check device probes the browser without downloading a model. Select the Qwen2.5 0.5B Q4_K_M model, 2,048 context tokens, CPU only and one thread. Start benchmark runs a fixed Dutch correction. Check the recipient (Daan) and closed gate yourself. PASS means visible generation.

## Model handling

- Without a selected file, Start opens the verified cache or fetches the exact [manifest](../models.json) object from Hugging Face into OPFS. The progress bar resets between download and cache verification.
- Under **Model source & cache**, choose the matching GGUF for temporary use. **Import file** stores it explicitly and detaches the picker. **Detach file** leaves the cache unchanged. Choose the appropriate model and quantization to inspect or remove a cached file.
- Every run verifies SHA-256. On interruption, recheck status and remove an incomplete entry before retrying. Other active sessions can block deletion. An unavailable cache still allows temporary files.
- The storage entry point uses a different namespace from phase one's lab cache. No automatic migration or duplicate import. For a first visit with a legacy copy, use a temporary file or remove the old data separately before downloading.
- Budgets screen likely failures. They cannot cap process memory. Shown local buffers are the sum of logged allocations, excluding browser, runtime and transient memory.

## Suites and interpretation

| Selection | Work performed | Check |
| --- | --- | --- |
| Check device | Profiler, isolation, WASM and adapter probes | No GGUF, stage weights or inference WASM request |
| Single device · CPU | Selected CPU threads, f16 KV | Actual thread count and CPU buffers |
| Single device · GPU | Eight layers or full offload | Verified offloaded count and WebGPU buffers. Physical acceleration still needs independent verification |
| Compare CPU and WebGPU | CPU pass then full GPU pass | Same scene and trial count, separate initialization |
| Cached loading | Two opens, each with its own session | Second source OPFS. Remove the entry first for a cold download |
| Long prompt | Synthetic repeated prefix scaled to the selected context | Read actual prompt count. Runtime timeouts or insufficient capacity can stop the run |
| Cancel and replay | End iteration at first text, dispose, reload the same file, repeat | First trial reports interruption to first new text in replayFirstMs |
| Concurrent audio simulation | Worker mixes and meters four synthetic 48 kHz channels every 20 ms during inference | Frame count and worst timer gap. This does not measure a microphone or Whisper backlog |
| [Two browsers](https://hydra-mesh.github.io/distributed-llm/stage/?participants=2) | Coordinator and one helper | Qwen ranges 0–11 and 12–23 |
| [Three browsers](https://hydra-mesh.github.io/distributed-llm/stage/?participants=3) | Coordinator and two helpers | Qwen ranges 0–7, 8–15 and 16–23 |

The local scene uses temperature zero, seed 42, up to 64 generated tokens and disabled prompt reuse. A pass initializes once and records each trial. First text includes prefill. Response time excludes opening and initialization. Decode rate comes from llama.cpp. Nearest-rank median and p95 use the latest pass. With automatic selection, inspect the actual backend column. Explicit GPU requires JSPI and shader-f16. The UI excludes known software adapters. Contexts above 32K require 4B, two or more threads, JSPI and three additional local CPU workers. GPU and long contexts remain experimental.

## Rooms

Use trusted peers and synthetic input only. Public signalling and STUN can expose connection metadata. For Stories260K follow the [story protocol](../../stage/README.md). For Qwen choose the pinned 491,400,032-byte Q4_K_M file **on every browser**. Helpers read only assigned ranges. The coordinator also reads embedding and output tensors.

1. Choose Qwen on every browser. Check **Allow** on helpers only. Review each device's WASM + KV budget before joining.
2. On the coordinator select **Create & copy**. Share the secret privately, paste it into each helper, then join on all browsers. The first accepted coordinator owns helper assignments until leave. Never put invitations in a URL or report.
3. On the coordinator choose **All room participants** and generate. The Qwen fixture counts from 1 to 10 in English and displays up to 16 token IDs. Check per-owner allocation and computation. Remote time includes helper execution. Bytes include successful activation requests and replies, excluding signalling, setup and WebRTC framing.
4. Save JSON, then **Leave** on each device. If a Qwen helper disconnects, leave and rejoin before running again. The UI starts fresh. The public stage API separately supports verified replay.

## Reports and privacy

**Save JSON** records this page's local attempts including categorized errors. **Export JSON** in rooms saves metrics without generated IDs, story, invitation or peer identifiers. Import either report on the main page for comparison. Local decode speed and room end-to-end throughput use separate tables. Imports accept local v2 and room v1 reports up to 32 MiB and 10,000 local rows. Each table shows its latest 100 measured rows. Imported values are displayed as text, never executed, persisted or re-exported. Saving a long session can exceed import limits.

## Reproduce

Run after a site build. Keep performance suites sequential.

```sh
node --test tests/bench.test.mjs
node tests/browser.mjs
node tests/bench.mjs
python3 lab/fetch.py q4
node tests/bench-suites.mjs
node tests/bench-room.mjs
```

Set `URL` to an existing site root with a trailing slash. The last two tests accept `MODEL` for the pinned local Q4 file. The room test uses two independent same-host Chromium launches, a loopback relay and host-only ICE. HTTPS sites can restrict insecure signalling. Use a trusted secure relay for physical testing. See [laptop protocol](../../tests/README.md) for cross-browser and endurance methods.

## Browser evidence

[Phase 2 results](../../tests/results/bench-v2.json) summarize one Linux cloud environment. The [deployment](https://github.com/hydra-mesh/distributed-llm/actions/runs/52012932050) used revision `9f0b7d4`. Single measurements include host variability. These are checks of execution and resource ownership, unsuitable for ranking hardware.

| Risk | Criterion | Observation |
| --- | --- | --- |
| Unsupported input | Two wrong files fail and controls recover | PASS in Chromium 161, Firefox 162 and Playwright WebKit 27.2 |
| Keyboard and reflow | Keyboard activates probe and start, focus outline visible, no page overflow at 320–1,280 CSS pixels or doubled body text | PASS in Chromium, including hosted pages |
| Inaccessible tables | axe-core with local and room reports loaded | PASS. An inconclusive empty-table check resolved after import. No violations in either view. Manual screen reader checks UNTESTED |
| Leaked worker targets | Zero observed within five seconds after each suite | PASS. Playwright listed three immediately after termination, zero after 1.63–2.04 seconds. Keep memory headroom during replacement |
| Cancel and rebuild | First new text after disposing and reloading | PASS in 4.19 seconds for a short Dutch prompt |
| Context growth | More than 500 populated input tokens with 2,048 capacity | PASS with 1,510 input tokens and 12 generated |
| Background contention | At least one concurrent synthetic audio frame | PASS with 113 frames. Longest gap was 31.7 ms at a 20 ms target, so timing remained imperfect |
| Hosted workers and OPFS | Isolated page with hosted worker and WASM, two verified generations from imported model, then eviction | PASS. Second read and verification took 2.28 seconds. Decode reached 28.36 tokens/s |
| Hosted cold cache | One explicit Q4 download and no second download | PASS. Download, OPFS write and verification took 237.65 seconds. Cached reopen and verification took 2.42 seconds. Both trials generated 40 tokens |
| Hosted Qwen split | Exact 16 IDs, compute on both owners, visible 24 layers, bounded traffic | PASS in two separate Chromium processes with loopback signalling. 34 successful round trips carried 246,432 bytes. First token after 10.10 seconds including load |
| Physical WebGPU and independent laptops | Confirm adapter activity and remote device observations | UNTESTED here |

The original immediate worker-count assertion also failed in [qualification](https://github.com/hydra-mesh/distributed-llm/actions/runs/52012949474). The revised harness records initial and final counts and keeps the zero-survivor requirement. Playwright target detach does not prove complete OS memory reclamation.

To retest the current public deployment, download the pinned Q4 model locally first and run the following. The hosted check uses a fresh browser context.

```sh
node tests/bench-hosted.mjs
URL=https://hydra-mesh.github.io/distributed-llm/ node tests/bench-room.mjs
```

Set `DOWNLOAD=1` on the first command for an explicit Hugging Face download instead of local import. The optional `REVISION` query differentiates cache entries only. Pages always serves the deployed version.
