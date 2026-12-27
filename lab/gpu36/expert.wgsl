// Fixed 8 x (2048 -> 512 -> 2048) routed MLP for the pinned UD-Q4_K_M.
// Upload 8 gate matrices followed by 8 up matrices, then 8 down matrices.
// Gate/up are Q4_K. Down is Q5_K or Q6_K depending on the layer.
override kind: u32;
const downStart = 16u * 512u * 2048u / 256u * 144u;

@group(0) @binding(0) var<storage, read> packed: array<u32>;
@group(0) @binding(1) var<storage, read> x: array<f32>;
@group(0) @binding(2) var<storage, read_write> hidden: array<f32>;
@group(0) @binding(3) var<storage, read_write> result: array<f32>;
var<workgroup> partial: array<f32, 64>;

fn octet(p: u32) -> u32 {
  return (packed[p >> 2u] >> ((p & 3u) * 8u)) & 255u;
}

fn weight(block: u32, i: u32) -> f32 {
  let lane = i % 32u;
  let group = i / 32u;
  if (kind == 14u) {
    // Adjacent 210-byte Q6_K blocks start on alternating half words.
    let p = block * 210u + downStart;
    let d = unpack2x16float(packed[(p + 208u) >> 2u])[(p >> 1u) & 1u];
    let scale = i32(octet(p + 192u + i / 16u) ^ 128u) - 128;
    let lo = octet(p + (i / 128u) * 64u + i % 64u) >> ((i & 64u) >> 4u);
    let hi = octet(p + 128u + (i / 128u) * 32u + lane) >> ((group & 3u) * 2u);
    return d * f32(scale) * f32(i32((lo & 15u) | ((hi & 3u) << 4u)) - 32);
  }
  let p = select(block * 144u, block * 176u + downStart, kind == 13u);
  let d = unpack2x16float(packed[p >> 2u]);
  let s = octet(p + 4u + group);
  let m = octet(p + 8u + group);
  let scale = select(s & 63u, (m & 15u) | ((octet(p + group) >> 6u) << 4u), group >= 4u);
  let minimum = select(m & 63u, (m >> 4u) | ((s >> 6u) << 4u), group >= 4u);
  let q = p + select(16u, 48u, kind == 13u) + 32u * (group / 2u) + lane;
  var code = (octet(q) >> ((group & 1u) * 4u)) & 15u;
  if (kind == 13u) {
    code |= ((octet(p + 16u + lane) >> group) & 1u) << 4u;
  }
  return d.x * f32(scale) * f32(code) - d.y * f32(minimum);
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) row: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let cols = select(512u, 2048u, kind == 12u);
  var sum = 0.0;
  for (var c = lane; c < cols; c += 64u) {
    var v = 0.0;
    if (kind == 12u) {
      v = x[c];
    } else {
      let j = (row.x / 2048u) * 512u + c;
      let gate = hidden[j];
      v = (gate / (1.0 + exp(-gate))) * hidden[4096u + j];
    }
    sum += weight((row.x * cols + c) / 256u, c % 256u) * v;
  }
  partial[lane] = sum;
  for (var stride = 32u; stride > 0u; stride >>= 1u) {
    workgroupBarrier();
    if (lane < stride) { partial[lane] += partial[lane + stride]; }
  }
  if (lane == 0u) {
    if (kind == 12u) { hidden[row.x] = partial[0]; }
    else { result[row.x] = partial[0]; }
  }
}
