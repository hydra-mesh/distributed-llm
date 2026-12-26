# Hydra Mesh · Distributed LLM

**Experimental.** [Open the browser bench](https://hydra-mesh.github.io/distributed-llm/) · [Results and recommendation](REPORT.md) · [Research log](JOURNAL.md)

Test a Dutch note locally using wllama 4.1.0 or [split Stories260K across browsers](https://hydra-mesh.github.io/distributed-llm/stage/). The local Qwen test requires an explicit download or an exact local GGUF. The room demo uses synthetic text and independent CPU layer owners. Neither accepts private transcripts. WebGPU is experimental.

**Start on a laptop.** Select CPU, Q4_K_M, 2048 tokens and three trials. Compare one and two threads. Save JSON before leaving. For the room test create an invitation, share it privately with your own devices, join on each, and run All room participants on one coordinator. Public signalling can expose connection metadata. [Instructions and limitations](tests/README.md)

**Run from source** with Node 24 and Git.

```sh
npm ci
npm run lint
npm test
npm run build
npm run dev
```

Open the loopback address printed by Vite. Never expose the development server to the network. The production Pages bundle excludes raw backend RPC.

| Experiment | Find it here |
|---|---|
| Qwen CPU, memory, precision, Dutch fixtures, ASR | [Local lab](lab/README.md) |
| Qwen over peer-network, two and three browser processes | [Trusted loopback lab](rpc/README.md) |
| Layer ownership, capacity, disconnect replay and file traffic | [Stage lab](stage/README.md) |
| Candidate matrix and wllama internals | [Technology](rpc/TECHNOLOGY.md) |
| Scheduler, artifact boundary and JS/TS examples | [Contracts](src/README.md) |
| Previous native trials | [History](HISTORY.md) |

Use the pinned dependencies for this Hydra experiment. Some Hydra libraries have no general redistribution grant. Confirm licensing before packaging them elsewhere. [Notices](public/NOTICES.txt) · [Isolation worker license](public/coi-LICENSE.txt). Model terms are linked in the labs. The production architecture is pending a decision.
