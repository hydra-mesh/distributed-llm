/** Synthetic capacity cases. No execution, network, download or performance claim. */
import models from '../../lab/catalog/models.json' with { type: 'json' }
import { estimateProfile, planProfileRanges } from './index.ts'
import { PlacementError } from '../placement.ts'

const variants = models
  .filter((m) => m.model === 'Qwen/Qwen3.6-35B-A3B')
  .sort((a, b) => b.bytes - a.bytes)
const budgets = [
  [16, 8],
  [16, 12, 10],
  [12, 10],
  [16, 16, 16],
]
const contexts = [4096, 32768, 65536, 98304, 131072]
const reserve = 2e9
const rows = []
for (const gb of budgets) {
  const devices = gb.map((n, i) => ({
    id: String(i),
    budget: n * 1e9,
    reserve,
    msPerLayer: i + 1,
    boundaryMs: 4,
  }))
  for (const tokens of contexts) {
    const fits = []
    for (const m of variants) {
      try {
        const { owners } = planProfileRanges(m, tokens, devices)
        fits.push({
          quant: m.quant,
          owners: owners.map(({ id, start, end, reservedTotalBytes }) => ({
            id,
            start,
            end,
            reservedTotalBytes,
          })),
        })
      } catch (e) {
        if (!(
          e instanceof PlacementError &&
          e.message.startsWith('Insufficient memory')
        ))
          throw e
      }
    }
    rows.push({ gb, tokens, fits })
  }
}
const q4 = variants.find((m) => m.quant === 'UD-Q4_K_M')
console.log(
  JSON.stringify(
    {
      kind: 'scenario',
      reserveBytesPerOwner: reserve,
      rows,
      whole: estimateProfile(q4, 131072),
      bounded: estimateProfile(q4, 131072, 2 ** 30),
    },
    null,
    2,
  ),
)
