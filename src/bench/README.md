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
