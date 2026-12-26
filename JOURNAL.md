# Research log

1. **Starting point** 4f0ba29, README only, no previous build/test entry. Inspected old main and sprint 3, owner brief and prompts d3f0049. Native peak reduction accompanied slower wall time. Test capacity and speed independently. Split local, RPC and contiguous trials into separate harnesses. Host has no /dev/dri. Avoid attributing software results to silicon.
2. **Integration** Pinned brand, profiler and network source in lockfile. Pages already uses workflow deployment. npm latest wllama is 4.1.0, so no independent newer npm release for comparison. Hypothesis for Pages is that a scoped isolation service worker can enable threaded CPU. Validate over HTTPS after deployment.
