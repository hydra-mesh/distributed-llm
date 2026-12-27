import { validate } from './check.mjs'
import { qwen36Memory } from '../../src/advisor/qwen36.ts'
const expected = qwen36Memory(131072, 0, 40, 0).kvBytes
const results = validate(expected, () => process.memoryUsage())
console.log(
  JSON.stringify(
    {
      ...results,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    null,
    2,
  ),
)
