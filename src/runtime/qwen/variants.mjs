// Fixed Qwen3.6-35B-A3B catalogue. lab/serial36/layouts.py checks each entry
// against the independently authenticated GGUF tensor directory.
import base from './layout.mjs'

// Bytes per 256 weights. FP32 tensors can have fewer than 256 elements.
const widths = {
  0: 1024,
  8: 272,
  12: 144,
  13: 176,
  14: 210,
  16: 66,
  17: 74,
  18: 98,
  23: 136,
}
const variants = [
  'UD-IQ2_M',
  'UD-Q2_K_XL',
  'UD-Q3_K_M',
  'UD-Q4_K_M',
  'UD-Q5_K_M',
  'UD-Q6_K',
  'Q8_0',
]

// Each row gives the GGML type in the order above. Unsloth uses mixed
// precision even within one layer. Layer indices are zero-based.
function kinds(name, original) {
  if (name === 'output') return [12, 12, 14, 14, 8, 8, 8]
  if (name === 'token_embd') return [13, 13, 14, 8, 8, 8, 8]
  const [, layer, tensor] = name.split('.')
  const second = layer === '1'
  if (tensor === 'ssm_alpha' || tensor === 'ssm_beta')
    return [0, 0, 0, 0, 0, 0, 8]
  if (original === 0) return [0, 0, 0, 0, 0, 0, 0]
  if (tensor === 'ffn_down_exps') {
    if (['34', '38', '39'].includes(layer)) return [23, 23, 14, 14, 8, 8, 8]
    return [18, second ? 23 : 18, 23, 13, 14, 14, 8]
  }
  if (tensor === 'ffn_gate_exps' || tensor === 'ffn_up_exps')
    return [16, second ? 18 : 17, 18, 12, 13, 14, 8]
  if (tensor === 'ssm_out' || tensor === 'ffn_down_shexp')
    return [14, second && tensor === 'ffn_down_shexp' ? 8 : 14, 8, 8, 8, 8, 8]
  const high = second || tensor === 'attn_k' || tensor === 'attn_v'
  return [13, high ? 14 : 13, 8, 8, 8, 8, 8]
}

// All seven verified headers share tensor order, dimensions and header size.
// Compute file offsets with Number, since most of these exceed 32 bits.
export function variantLayout(quant) {
  const column = variants.indexOf(quant)
  if (column < 0) throw Error('Unknown Qwen3.6 quantization')
  const layout = {}
  let offset = base.output.offset
  for (const [name, source] of Object.entries(base)) {
    const dims = source.dims.slice()
    const kind = kinds(name, source.kind)[column]
    const bytes = (dims.reduce((a, b) => a * b) * widths[kind]) / 256
    layout[name] = { dims, kind, offset, bytes }
    offset += bytes
  }
  return layout
}
