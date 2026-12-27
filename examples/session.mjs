// Node 24. Deliberately pure. No hardware probe, worker, network or file I/O.
import {
  planSession,
  deviceAssignment,
  projectedStorage,
} from '../src/advisor/index.ts'
import models from '../lab/catalog/models.json' with { type: 'json' }

const family = ['UD-Q5_K_M', 'UD-Q4_K_M', 'UD-Q3_K_M'].map((q) =>
  models.find((m) => m.id === 'Qwen3.6-35B-A3B-' + q),
)
const sha256 = family[1].files[0].sha256
const laptops = [13, 9, 7].map((gb, i) => ({
  id: 'ABC'[i],
  ramBytes: gb * 1e9,
  freeBytes: [2, 11, 8][i] * 1e9,
  msPerLayer: i + 1,
  boundaryMs: 3,
  inventory: i === 0 ? [{ sha256, parts: 'all' }] : [],
}))
const request = { laptops, models: family, contextTokens: 131072, copies: 2 }
const { options, rejected } = planSession(request)
const [start] = options
if (!start) throw Error('No offline option')
const next = planSession({
  ...request,
  laptops: projectedStorage(laptops, start, true),
})
console.log(
  JSON.stringify(
    {
      model: start.modelId,
      rejected,
      internetBytes: start.internetBytes,
      peerBytes: start.peerBytes,
      owners: start.owners.map((o) => ({
        id: o.id,
        layers: o.end - o.start,
        ramBytes: o.ramBytes,
      })),
      optionalCopies: start.replicas.length,
      optionalPeerBytes: start.replicas.reduce((s, t) => s + t.bytes, 0),
      twoCopies: start.partCopies.filter((n) => n >= 2).length,
      requiredAtB: deviceAssignment(start, 'B').required.length,
      nextSessionRequired: next.options[0].required.length,
    },
    null,
    2,
  ),
)
