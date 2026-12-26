import { plan, Cursor, type Device } from '../src/placement.ts'
import { footprint } from '../src/profile.ts'
import files from '../lab/layers.json' with { type: 'json' }
const estimate = footprint(files.q4, 8192)
const cpu: Device = {
  id: 'owner',
  budget: 2 ** 31,
  reserve: estimate.shared + 900 * 2 ** 20,
  msPerLayer: 2,
  boundaryMs: 0,
}
const c = new Cursor()
console.log(plan([cpu], estimate.layers), c.accept(c.replace(), 0))
