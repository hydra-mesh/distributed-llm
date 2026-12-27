# Hydra Mesh · Distributed LLM

Browser-first ESM and TypeScript for **local GGUF inference**, **independent model storage** and **experimental distributed inference**. No mandatory Hydra runtime packages. [Try the benchmark](https://hydra-mesh.github.io/distributed-llm/) · [Open a room](https://hydra-mesh.github.io/distributed-llm/stage/) · [Qualification](PHASE2.md)

Start locally. Only the pinned Qwen2.5 0.5B Q4_K_M currently supports the public distributed API. It reduces required weights per owner. The CPU stage path is slower than optimized local wllama. Use trusted peers, synthetic data and human review.

## Adaptive model choice and Dutch notes

[Read the Dutch handover](MOE.md) · [Advisor API](src/advisor/) · [GGUF catalogue](lab/catalog/) · [D&D quality](lab/dutch/) · [9B to 4B handover](lab/switch/)

The host supplies storage, authenticated request/reply transport and scheduling decisions. No Hydra service is a runtime dependency. Use [assessProfiles and hybridOptions](src/advisor/README.md#host-controlled-scheduling) to inspect offers without selecting a winner. [Hybrid research](lab/moe/README.md#hybride-uitvoering-met-wisselende-budgetten) lets the host change routed expert ownership at token boundaries while preserving attention state.

The separate [35B lab](lab/moe/) runs the full pinned Qwen3.6-35B-A3B from disk with bounded expert caches. Two browser processes on one host executed both layer and expert partitions over WebRTC. This is a fixed text fixture with a 512-position limit. Neither the lab nor the scheduler estimates qualify live 128K notes. The public stage adapter still supports only the pinned Qwen2.5 layout.

## Install from GitHub

Use Node 24, Git and npm with package preparation enabled. The Git build installs development tools temporarily. The runtime dependencies are wllama 4.1.0 and @noble/hashes 2.5.1.

```sh
npm install github:hydra-mesh/distributed-llm#3bc0bca34c347f5aed6f932586e2c5cd146e6167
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
