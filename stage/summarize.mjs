import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync(process.argv[2]))
if (data.status !== 'PASS') throw Error('Missing complete run')
function median(values) {
  const valid = values.filter(Number.isFinite).sort((a, b) => a - b)
  return valid[Math.ceil(valid.length * 0.5) - 1]?.toFixed(2) ?? '—'
}
console.log('mode tokens/s gap-p95-ms control-p95-ms file-Mbps overlap-MiB')
for (const mode of ['idle', 'control', 'split', 'shared', 'paced']) {
  const rows = data.runs.filter((r) => r.mode === mode)
  const metrics = [
    (r) => 192000 / r.elapsedMs,
    (r) => r.step[2],
    (r) => r.control[2],
    (r) => r.mbps,
    (r) => (r.fileMs ? (r.lastAcked - r.firstAcked) / 1048576 : null),
  ]
  console.log(mode, ...metrics.map((get) => median(rows.map(get))))
}
