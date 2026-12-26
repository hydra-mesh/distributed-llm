import { plan } from '../src/placement.ts'
const a = { id: 'a', budget: 1024, reserve: 128, msPerLayer: 1, boundaryMs: 2 }
console.log(plan([a, { ...a, id: 'b' }], [512, 512]).stages)
