/** Summarize nearest-rank percentiles of the matched trial rows only. */
import { readFileSync } from 'node:fs'
const field = (rows, key, p = 0.5) => {
  const values = rows
    .map((r) => r.timings?.[key] ?? r[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  return values[Math.ceil(values.length * p) - 1]?.toFixed(2)
}
for (const path of process.argv.slice(2)) {
  const { rows } = JSON.parse(readFileSync(path))
  console.table(
    rows.map((r) => {
      const trials = r.requests.filter((req) => req.id.startsWith('trial'))
      return {
        q: r.q,
        t: r.params.n_threads,
        rpc: r.params.rpc_workers ?? 0,
        n: trials.length,
        loadMs: Math.round(r.loadMs),
        MiB: Math.round((r.loadedKiB - r.initialKiB) / 1024),
        prefill: field(trials, 'prompt_per_second'),
        decode: field(trials, 'predicted_per_second'),
        TTFT: field(trials, 'firstMs'),
        p95TTFT: field(trials, 'firstMs', 0.95),
        total: field(trials, 'totalMs'),
        p95Total: field(trials, 'totalMs', 0.95),
        same: trials.length > 0 && trials.every((t) => t.text === trials[0].text),
        status: r.status,
      }
    }),
  )
}
