# What the earlier trials established

Historical measurements from [Hydra main e9ed443](https://github.com/sander-van-damme/hydra/tree/e9ed44318f97b095a4352b535125d9e78afc4cf7) and [sprint 3 b0ff643](https://github.com/sander-van-damme/hydra/blob/b0ff643f9b86d1d7b44ec999c601aca87968ad36/docs/FEASIBILITY-SPRINT-3-RESULTS.md). No historical implementation or corpus copied.

**Sprint 2.** Linux, four CPU equivalents, same host, Qwen2.5 0.5B Instruct Q4_K_M. Short requests, nine samples per cell. Different servers, prefix reuse and token accounting preclude ranking engines by decode speed.

| Native CPU runtime | Processes | Median wall s | p95 s | Peak MiB by process | Median received KiB |
|---|---:|---:|---:|---|---:|
| Skippy 0.80.18 |1|0.685|0.753|639|6|
| Skippy repaired |3|0.981|1.053|331/207/344|294|
| Prima.cpp 288df6a |1|0.434|0.611|491|5|
| Prima.cpp |3|0.495|0.678|316/175/174|142|

Skippy needed the coordinator endpoint in the topology for the final return. Prima needed CLI workers and a server on rank zero. Both ran through five processes. Three stages each allocated 8 MiB f16 KV at 2K. Skippy also ran hybrid Qwen3.5 4B Q4 at 2K (4.656 s median, 2080/1468/1959 MiB), Prima failed to load it. Disk mapping did not demonstrate expert placement. Managed Chromium produced zero ICE host candidates under a UDP restriction. WSS succeeded.

**Sprint 3.** Native Mesh 0.81.0 bundled Skippy 0.80.13 over Iroh. Automatic placement could skip a peer. Locked three-owner inference survived concurrent PCM and bulk traffic but 1 GiB transfer raised first-token time from 1.002 to 1.485 s in the reported comparison. Rejoining a stage left stale routes. Rebuilding compute with input retained by a separate observer completed in 16.591 s. Windows membership missed departure at 40 s. Use independent leases and volatile replay. Browser gateway clients did not own layers.

**Direction change.** Sprint 4 reported native dependency failures targeting WASM/WASI. The owner ended Skippy work. Sprint 4B and docs/research propose browser llama.cpp, one peer-network data plane, measured admission, live transcript replication and protecting ASR. Mixed GPU, SSD experts, live migration and 35B/128K remained hypotheses. Preserve the old benchmarks/feasibility patterns (offline digest checks, rank logs, cursor and replay checks). For English evaluation, benchmarks/crd3/prepare.py pins [CRD3](https://github.com/RevanthRameshkumar/CRD3/tree/7fd4515eea411f0f9c5d0a03a8b6b8b2da464e81) by blob and split, 159 episodes, CC BY-SA 4.0 with upstream credits. Use separate synthetic Dutch references here.
