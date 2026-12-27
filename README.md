# Hydra Mesh · Distributed LLM

Browser-first ESM and TypeScript for **local GGUF inference**, **independent model storage** and **experimental distributed inference**. No mandatory Hydra runtime packages. [Try the benchmark](https://hydra-mesh.github.io/distributed-llm/) · [Open a room](https://hydra-mesh.github.io/distributed-llm/stage/) · [Qualification](PHASE2.md)

Start locally. The public distributed paths support pinned Qwen2.5 0.5B Q4_K_M via `generateStages` and seven experimental Qwen3.6-35B-A3B quantizations via `openQwen36Stage`. It reduces required weights per owner. The CPU stage path is slower than optimized local wllama. Use trusted peers, synthetic data and human review.

## Planning a session and preparing each laptop

Use `@hydra-mesh/distributed-llm/advisor` in the scheduler. `planSession` evaluates permitted Qwen3.6 quantizations against the initial RAM grants, free disk and verified parts on every laptop. It returns alternatives and transfer requests. Use `@hydra-mesh/distributed-llm/runtime` on each device to prepare its own assignment with host-supplied storage and transport. Internet downloads require an explicit allowance at planning and execution. [Dutch integration guide](src/runtime/) · [Three-laptop example](examples/session.mjs) · [Peer copy of one complete layer](lab/sharing/)

## Public Qwen3.6 browser inference

[Full test from planning to a Dutch note](lab/chain/) · [Three browsers and recovery](lab/fleet/) · [Runtime API](src/runtime/README.md#qwen36-met-een-of-meer-deelnemers)

Use `planQwen36Session` for the disk-backed runtime. Pass `quantizations` in preference order or omit it for UD-Q4_K_M. It accounts for the FP32 context, recurrent state, dense weights and each owner's expert cache. The scheduler reserves overhead separately. Use `deviceAssignment` and verified part Blobs with `openQwen36Stage` on each participant. Only the coordinator needs `qwen36Tokenizer`. A single owner runs without transport. Multiple owners use contiguous ranges with host-supplied transport and a fresh shared session ID.

Workers can handle sequential requests, stream generated IDs and reuse a matching processed prefix. The decoder accepts up to 131,072 positions including output. The [synthetic 5 GiB KV test](lab/kv36/) covers all 160 heads at the last position in Node and Chromium. Full-model long-context speed, quality and stability remain unqualified.

## Adaptive model choice and Dutch notes

[Read the Dutch handover](MOE.md) · [Advisor API](src/advisor/) · [GGUF catalogue](lab/catalog/) · [D&D quality](lab/dutch/) · [9B to 4B handover](lab/switch/)

The host supplies storage, authenticated request/reply transport and scheduling decisions. No Hydra service is a runtime dependency. Use [assessProfiles and hybridOptions](src/advisor/README.md#host-controlled-scheduling) to inspect offers without selecting a winner. [Hybrid research](lab/moe/README.md#hybride-uitvoering-met-wisselende-budgetten) lets the host change routed expert ownership at token boundaries while preserving attention state.

The separate [35B lab](lab/moe/) runs the full pinned Qwen3.6-35B-A3B from disk with bounded expert caches. Two browser processes on one host executed both layer and expert partitions over WebRTC. The [two-owner API](src/runtime/README.md#dynamische-verdeling-van-gerouteerde-experts) can move expert work at each token boundary while layer state stays in place. The helper needs preverified copies of the additional layers. [Concurrent transcription and routing](lab/routing36/) uses an in-memory transport. Live 128K notes remain unqualified.

The [WebGPU shader](lab/gpu36/) runs selected expert projections on a software adapter. The [four-quantization probe](lab/quant36/) compares one routed bank against native GGML. The [serial qualification workflow](.github/workflows/serial36.yml) checks complete models against native inference, one download at a time.

WebRTC measurements apply to the pinned development dependency [peer-network f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e). Recheck compatibility, latency and failure behavior before changing revisions. The runtime accepts an injected transport and opens no WebRTC connection itself.

## Install from GitHub

Use Node 24, Git and npm with package preparation enabled. The Git build installs development tools temporarily. The runtime dependencies are wllama 4.1.0 and @noble/hashes 2.5.1.

```sh
npm install github:hydra-mesh/distributed-llm#397b4898cfac139dfabc3b15c520fea86c92fec4
```

For Vite dev, add `optimizeDeps: { exclude: ['@hydra-mesh/distributed-llm'] }` to your config. Use HTTPS or localhost. See [the complete Vite app](examples/vite/). For **plain JavaScript**, serve the installed package's `lib/browser.html` and adjacent `lib/browser/` directory together. [Source](examples/browser.html)

```js
import { loadLocal } from '@hydra-mesh/distributed-llm'

// Pass a trusted GGUF File selected by the user.
export async function summarize(file, output) {
  const session = await loadLocal({ model: file, backend: 'cpu', threads: 1 })
  try {
    for await (const text of session.generate({
      prompt: 'Tel van één tot drie.', maxTokens: 12,
    })) output.append(document.createTextNode(text))
  } finally {
    await session.dispose()
  }
}
```

## Public entry points

All named function exports are also available at the package root.

| Subpath | Use |
|---|---|
| [local](src/local/) | Load files or stored shards, stream text, inspect effective settings and cancel |
| [storage](src/storage/) | Import, enumerate, lease, read and remove artifacts without loading inference |
| [distributed](src/distributed/) | Plan, serve and execute pinned Qwen stages, connect a transport, verify replay |
| [advisor](src/advisor/) | Assess measured offers, account for replay and context growth, simulate alternative layouts |
| [runtime](src/runtime/) | Prepare local parts, expose assigned byte ranges and use existing local or distributed engines |
| [parts.json](lab/serial36/parts.json) | [Seven complete Qwen3.6 variants](lab/serial36/), indexed by quantization with 41 part digests each |
| [parts-q4.json](lab/moe/parts-q4.json) | Trusted file offsets and per-part SHA-256 for the pinned Qwen3.6 UD-Q4_K_M |
| [models.json](lab/catalog/models.json) | Import pinned optional profiles separately. No automatic weight downloads |
| [placement and profile](src/README.md) | Estimate state, evaluate ordered ranges and fence callbacks |

## Develop

```sh
npm ci
npm run lint
npm test
npm run build
npx playwright install --with-deps chromium firefox webkit
npm run consumer
npm run dev
```

See [browser tests](tests/README.md), [benchmark controls](src/bench/), [phase-one results](REPORT.md), [lab](lab/), [private RPC experiments](rpc/) and [history](HISTORY.md). Keep the raw RPC harness off public servers. Review [notices](public/NOTICES.txt), model terms and separate library licenses before redistributing.
