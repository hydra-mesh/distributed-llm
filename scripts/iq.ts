// Qwen3.6 routed expert formats. GGML layout and grids under the MIT license,
// see public/IQ-NOTICE.txt. Reserve the first WASM page for the static grids.
import { iq2xxs_grid, iq2xs_grid, iq3xxs_grid, ksigns64 } from './iq-tables'

@inline
function half(p: i32): f32 {
  const b = i32(load<u16>(p)),
    m = b & 32767
  const d =
    m < 1024
      ? f32(m) * f32(5.960464477539063e-8)
      : reinterpret<f32>((m + 114688) << 13)
  return b >= 32768 ? -d : d
}

// Multiply 16 signed byte values by 16 FP32 inputs. Keep four partial sums.
@inline
function dot(x: i32, v: v128): v128 {
  const lo = i16x8.extend_low_i8x16_s(v),
    hi = i16x8.extend_high_i8x16_s(v)
  const a = f32x4.mul(
    v128.load(x),
    f32x4.convert_i32x4_s(i32x4.extend_low_i16x8_s(lo)),
  )
  const b = f32x4.mul(
    v128.load(x + 16),
    f32x4.convert_i32x4_s(i32x4.extend_high_i16x8_s(lo)),
  )
  const c = f32x4.mul(
    v128.load(x + 32),
    f32x4.convert_i32x4_s(i32x4.extend_low_i16x8_s(hi)),
  )
  const d = f32x4.mul(
    v128.load(x + 48),
    f32x4.convert_i32x4_s(i32x4.extend_high_i16x8_s(hi)),
  )
  return f32x4.add(f32x4.add(a, b), f32x4.add(c, d))
}

// Pair two eight-byte grids, negating selected bytes by sign masks.
@inline
function signedPair(a: i64, b: i64, sa: i32, sb: i32): v128 {
  const codes = i64x2.replace_lane(i64x2.splat(a), 1, b)
  const signs = i64x2.replace_lane(
    v128.load64_zero(ksigns64 + 8 * sa),
    1,
    load<i64>(ksigns64 + 8 * sb),
  )
  return i8x16.sub(v128.xor(codes, signs), signs)
}

@inline
function grid3(p: i32): i64 {
  const a = load<u32>(iq3xxs_grid + 4 * i32(load<u8>(p)))
  const b = load<u32>(iq3xxs_grid + 4 * i32(load<u8>(p + 1)))
  return i64(a) | (i64(b) << 32)
}

// IQ2_XXS and IQ3_XXS share a seven-bit sign index per eight elements
// and one four-bit scale per group. IQ3 stores all scales/signs at the end.
@inline
function xxs(w: i32, x: i32, cols: i32, three: bool): v128 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 256, w += three ? 98 : 66) {
    const d = half(w) * (three ? f32(0.5) : f32(0.25))
    for (let g = 0; g < 8; g++) {
      const p = w + 2 + 8 * g
      const info = load<i32>(three ? w + 66 + 4 * g : p + 4)
      const scale = f32x4.splat(d * (f32(0.5) + f32(info >>> 28)))
      for (let j = 0; j < 4; j += 2, x += 64) {
        const a = three
          ? grid3(p + 2 * j)
          : load<i64>(iq2xxs_grid + 8 * i32(load<u8>(p + j)))
        const b = three
          ? grid3(p + 2 * j + 2)
          : load<i64>(iq2xxs_grid + 8 * i32(load<u8>(p + j + 1)))
        const signs = info >>> (7 * j)
        total = f32x4.add(
          total,
          f32x4.mul(
            scale,
            dot(x, signedPair(a, b, signs & 127, (signs >> 7) & 127)),
          ),
        )
      }
    }
  }
  return total
}

// IQ2_XS stores the 9-bit grid index and 7-bit sign index in one word.
function iq2xs(w: i32, x: i32, cols: i32): v128 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 256, w += 74) {
    const d = half(w) * f32(0.25)
    for (let g = 0; g < 16; g++, x += 64) {
      const code = (i32(load<u8>(w + 66 + (g >> 1))) >> ((g & 1) * 4)) & 15
      const scale = f32x4.splat(d * (f32(0.5) + f32(code)))
      const a = i32(load<u16>(w + 2 + 4 * g)),
        b = i32(load<u16>(w + 4 + 4 * g))
      const pair = signedPair(
        load<i64>(iq2xs_grid + 8 * (a & 511)),
        load<i64>(iq2xs_grid + 8 * (b & 511)),
        a >> 9,
        b >> 9,
      )
      total = f32x4.add(total, f32x4.mul(scale, dot(x, pair)))
    }
  }
  return total
}

// Each 32-element IQ4_XS group has a signed six-bit scale and 16 bytes
// holding low and high nibbles for the first and second half respectively.
function iq4xs(w: i32, x: i32, cols: i32): v128 {
  const codes = i8x16(
    -127,
    -104,
    -83,
    -65,
    -49,
    -35,
    -22,
    -10,
    1,
    13,
    25,
    38,
    53,
    69,
    89,
    113,
  )
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 256, w += 136) {
    const d = half(w),
      high = i32(load<u16>(w + 2))
    for (let g = 0; g < 8; g++, x += 128) {
      const low = (i32(load<u8>(w + 4 + (g >> 1))) >> ((g & 1) * 4)) & 15
      const scale = f32x4.splat(
        d * f32((low | (((high >> (2 * g)) & 3) << 4)) - 32),
      )
      const q = v128.load(w + 8 + 16 * g)
      const a = i8x16.swizzle(codes, v128.and(q, i8x16.splat(15)))
      const b = i8x16.swizzle(codes, i8x16.shr_u(q, 4))
      total = f32x4.add(
        total,
        f32x4.mul(scale, f32x4.add(dot(x, a), dot(x + 64, b))),
      )
    }
  }
  return total
}

export function iqDot(kind: i32, w: i32, x: i32, cols: i32): f32 {
  if (w < 65536 || x < 65536 || cols <= 0 || (cols & 255) != 0) unreachable()
  let v = f32x4.splat(0)
  if (kind == 16) v = xxs(w, x, cols, false)
  else if (kind == 17) v = iq2xs(w, x, cols)
  else if (kind == 18) v = xxs(w, x, cols, true)
  else if (kind == 23) v = iq4xs(w, x, cols)
  else unreachable()
  return (
    f32x4.extract_lane(v, 0) +
    f32x4.extract_lane(v, 1) +
    f32x4.extract_lane(v, 2) +
    f32x4.extract_lane(v, 3)
  )
}
