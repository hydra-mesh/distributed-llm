import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import models from '../lab/catalog/models.json' with { type: 'json' }
import base from '../src/runtime/qwen/layout.mjs'
import { variantLayout } from '../src/runtime/qwen/variants.mjs'

// Directory digests from the tensor descriptors and offsets in the original
// GGUFs. Regenerate with python3 lab/serial36/layouts.py (no full downloads).
const expected = {
  Q8_0: '6e2cabd2743c2afa2691af7602c69269c3cb448942256d9d214029d27478872d',
  'UD-IQ2_M':
    'c662f0401fa3222070eed090a504027ce6472cefa1412414e37e8ce96d5ff581',
  'UD-Q2_K_XL':
    '08c290e15464eaa00acf48733bbfa82753672dda81b1fff8709b4c5f81b48623',
  'UD-Q3_K_M':
    '198f6b4aff76e23fa954c8e532438d57d5336979bdaf557dba482c4b3de1f9d8',
  'UD-Q4_K_M':
    'e969c7846dc690ddbf9e78cb99ed5331ebdc0951bf11b0c752d0fd4ac1f7e07e',
  'UD-Q5_K_M':
    '39515286143e76a75d9c2c8ebb342a969e755dd29c830e67fb8a7bba4d73a585',
  'UD-Q6_K': 'b7f313f34cab64b8c127c94d4ea7640b0b502e76a6f6ed9f10dde3b3fe93a05a',
}

test('all seven browser tensor directories match independently verified GGUF headers', () => {
  const variants = models.filter((m) => m.id.startsWith('Qwen3.6-35B-A3B-'))
  assert.deepEqual(
    variants.map((m) => m.quant).sort(),
    Object.keys(expected).sort(),
  )
  for (const m of variants) {
    const layout = variantLayout(m.quant)
    assert.equal(
      createHash('sha256').update(JSON.stringify(layout)).digest('hex'),
      expected[m.quant],
      m.quant,
    )
    assert.deepEqual(Object.keys(layout), Object.keys(base))
    let offset = m.headerBytes,
      previousPart = 0
    const parts = [m.headerBytes, ...Array(40).fill(0)],
      experts = Array(40).fill(0)
    for (const [name, v] of Object.entries(layout)) {
      assert.deepEqual(v.dims, base[name].dims)
      assert.equal(v.offset, offset)
      assert.ok(v.bytes > 0 && v.bytes % 32 === 0)
      const part = name.startsWith('blk.') ? Number(name.split('.')[1]) + 1 : 0
      assert.ok(part === previousPart || part === previousPart + 1)
      previousPart = part
      parts[part] += v.bytes
      if (name.endsWith('_exps')) experts[part - 1] += v.bytes
      offset += v.bytes
    }
    assert.equal(offset, m.bytes)
    assert.deepEqual(parts, [m.sharedBytes, ...m.blockBytes])
    assert.deepEqual(experts, m.routedExpertBytes)
  }
  assert.deepEqual(variantLayout('UD-Q4_K_M'), base)
})

test('unknown layouts fail closed and one worker cannot mutate the next layout', () => {
  for (const invalid of [
    '__proto__',
    'Q4_K_M',
    'UD-Q7_K',
    null,
    undefined,
    ['Q8_0'],
  ])
    assert.throws(() => variantLayout(invalid), /quantization/)
  const layout = variantLayout('UD-IQ2_M')
  layout.output.kind = 999
  layout.token_embd.dims[0] = 1
  assert.equal(variantLayout('UD-IQ2_M').output.kind, 12)
  assert.equal(variantLayout('UD-IQ2_M').token_embd.dims[0], 2048)
  assert.equal(base.token_embd.dims[0], 2048)
})
