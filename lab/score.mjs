/** Exact decisions and gold facts alongside the generated text for human review. */
import { readFileSync } from 'node:fs'
import { scenes } from './cases.mjs'
for (const path of process.argv.slice(2)) {
  const { rows } = JSON.parse(readFileSync(path))
  for (const { q, requests } of rows) {
    const confusion = { TP: 0, FP: 0, FN: 0, TN: 0, invalid: 0 }
    const notes = []
    const gates = []
    for (const { id, facts } of scenes) {
      const gate = requests.find((r) => r.id === id + '-gate')
      if (gate) {
        const decision = gate.text.trim().toUpperCase()
        const label =
          decision === 'JA'
            ? facts.length
              ? 'TP'
              : 'FP'
            : decision === 'NEE'
              ? facts.length
                ? 'FN'
                : 'TN'
              : 'invalid'
        confusion[label]++
        gates.push({ id, decision, label, ms: gate.totalMs })
      }
      const note = requests.find((r) => r.id === id + '-note')
      if (note) notes.push({ id, facts, note: note.text, ms: note.totalMs, finish: note.reason })
    }
    const median = (entries) =>
      entries.map((e) => e.ms).sort((a, b) => a - b)[Math.ceil(entries.length / 2) - 1]
    console.log(
      JSON.stringify(
        { q, confusion, gates, notes, gateMedianMs: median(gates), noteMedianMs: median(notes) },
        null,
        2,
      ),
    )
  }
}
