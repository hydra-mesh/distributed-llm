// Fixed GGML block layouts. All addresses and loop bounds come from the pinned manifest.
// Convert finite IEEE binary16 scales including subnormals.
@inline
function half(p: i32): f32 {
  const b = load<u16>(p) as i32
  const m = b & 32767
  const value =
    m < 1024
      ? f32(m) * f32(5.960464477539063e-8)
      : reinterpret<f32>((m + 114688) << 13)
  return b >= 32768 ? -value : value
}

// Q5_0 has 16 packed bytes and a 32-bit bitplane.
export function embedding(w: i32, y: i32): void {
  for (let i = 0; i < 896; i += 32, w += 22) {
    const d = half(w),
      bits = load<u32>(w + 2)
    for (let j = 0; j < 32; j++) {
      const n = (i32(load<u8>(w + 6 + (j & 15))) >> ((j >> 4) * 4)) & 15
      store<f32>(
        y + 4 * (i + j),
        d * f32(i32(n) + i32((bits >> j) & 1) * 16 - 16),
      )
    }
  }
}

// Convert 16 signed bytes in register, accumulating four independent FP32 lanes.
@inline
function dot16(x: i32, bytes: v128): v128 {
  const lo = i16x8.extend_low_i8x16_s(bytes)
  const hi = i16x8.extend_high_i8x16_s(bytes)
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

@inline
function horizontal(v: v128): f32 {
  return (
    f32x4.extract_lane(v, 0) +
    f32x4.extract_lane(v, 1) +
    f32x4.extract_lane(v, 2) +
    f32x4.extract_lane(v, 3)
  )
}

// A zero bit in the fifth plane contributes -16 to the corresponding nibble.
@inline
function sign16(p: i32): v128 {
  const bits = i8x16.shuffle(
    v128.load8_splat(p),
    v128.load8_splat(p + 1),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    16,
    16,
    16,
    16,
    16,
    16,
    16,
    16,
  )
  const mask = i8x16(1, 2, 4, 8, 16, 32, 64, -128, 1, 2, 4, 8, 16, 32, 64, -128)
  return v128.and(
    i8x16.eq(v128.and(bits, mask), i8x16.splat(0)),
    i8x16.splat(-16),
  )
}

function q5(w: i32, x: i32, cols: i32): f32 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 32, w += 22, x += 128) {
    const v = v128.load(w + 6)
    const lo = v128.or(v128.and(v, i8x16.splat(15)), sign16(w + 2))
    const hi = v128.or(i8x16.shr_u(v, 4), sign16(w + 4))
    const sum = f32x4.add(dot16(x, lo), dot16(x + 64, hi))
    total = f32x4.add(total, f32x4.mul(f32x4.splat(half(w)), sum))
  }
  return horizontal(total)
}

function q8(w: i32, x: i32, cols: i32): f32 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 32, w += 34, x += 128) {
    let sum = f32x4.splat(0)
    for (let j = 0; j < 32; j += 8) {
      const v = v128.load8x8_s(w + 2 + j)
      sum = f32x4.add(
        sum,
        f32x4.mul(
          v128.load(x + 4 * j),
          f32x4.convert_i32x4_s(i32x4.extend_low_i16x8_s(v)),
        ),
      )
      sum = f32x4.add(
        sum,
        f32x4.mul(
          v128.load(x + 4 * j + 16),
          f32x4.convert_i32x4_s(i32x4.extend_high_i16x8_s(v)),
        ),
      )
    }
    total = f32x4.add(total, f32x4.mul(f32x4.splat(half(w)), sum))
  }
  return (
    f32x4.extract_lane(total, 0) +
    f32x4.extract_lane(total, 1) +
    f32x4.extract_lane(total, 2) +
    f32x4.extract_lane(total, 3)
  )
}

// Q6_K stores four 32-element groups per half superblock.
function q6(w: i32, x: i32, cols: i32): f32 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 256, w += 210) {
    for (let g = 0; g < 16; g++, x += 64) {
      const scale = half(w + 208) * f32(load<i8>(w + 192 + g))
      const q = w + (g >> 3) * 64 + (g & 2) * 16 + (g & 1) * 16
      const h = w + 128 + (g >> 3) * 32 + (g & 1) * 16
      const low = v128.and(i8x16.shr_u(v128.load(q), g & 4), i8x16.splat(15))
      const high = v128.and(i8x16.shr_u(v128.load(h), g & 6), i8x16.splat(3))
      const v = i8x16.sub(v128.or(low, i8x16.shl(high, 4)), i8x16.splat(32))
      total = f32x4.add(total, f32x4.mul(f32x4.splat(scale), dot16(x, v)))
    }
  }
  return horizontal(total)
}

// Q5_K inserts a 32-byte fifth bitplane before the Q4_K nibbles.
@inline
function q4(w: i32, x: i32, cols: i32, fifth: bool): f32 {
  let total = f32x4.splat(0)
  for (let i = 0; i < cols; i += 256, w += fifth ? 176 : 144) {
    for (let g = 0; g < 8; g++) {
      const s = w + 4 + g
      const a = i32(load<u8>(s)),
        b = i32(load<u8>(s + 4))
      const scale =
        half(w) *
        f32(g < 4 ? a & 63 : (b & 15) | ((i32(load<u8>(s - 4)) >> 6) << 4))
      const min = half(w + 2) * f32(g < 4 ? b & 63 : (b >> 4) | ((a >> 6) << 4))
      for (let j = 0; j < 32; j += 16, x += 64) {
        const packed = v128.load(w + (fifth ? 48 : 16) + 32 * (g >> 1) + j)
        let codes = v128.and(
          i8x16.shr_u(packed, (g & 1) * 4),
          i8x16.splat(15),
        )
        if (fifth) {
          const plane = i8x16.shr_u(v128.load(w + 16 + j), g)
          codes = v128.or(codes, i8x16.shl(v128.and(plane, i8x16.splat(1)), 4))
        }
        const sum = f32x4.add(
          f32x4.add(v128.load(x), v128.load(x + 16)),
          f32x4.add(v128.load(x + 32), v128.load(x + 48)),
        )
        const product = f32x4.mul(f32x4.splat(scale), dot16(x, codes))
        total = f32x4.add(
          total,
          f32x4.sub(product, f32x4.mul(f32x4.splat(min), sum)),
        )
      }
    }
  }
  return horizontal(total)
}

export function project(
  kind: i32,
  w: i32,
  x: i32,
  y: i32,
  cols: i32,
  rows: i32,
  stride: i32,
): void {
  for (let r = 0; r < rows; r++, w += stride) {
    const v =
      kind == 8
        ? q8(w, x, cols)
        : kind == 6
          ? q5(w, x, cols)
          : kind == 14
            ? q6(w, x, cols)
            : kind == 13 ? q4(w, x, cols, true) : q4(w, x, cols, false)
    store<f32>(y + 4 * r, v)
  }
}
