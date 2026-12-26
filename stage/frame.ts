/** A generation nonce, absolute token position, then a 64-wide FP32 vector. */
export function frame(lease: string, pos: number, x: Float32Array) {
  if (
    typeof lease !== 'string' ||
    !/^[0-9a-f]{32}$/.test(lease) ||
    !Number.isInteger(pos) ||
    pos < 0 ||
    pos >= 512 ||
    !(x instanceof Float32Array) ||
    x.length !== 64
  )
    throw Error('Bad activation dimensions')
  const b = new Uint8Array(276)
  b.set(Uint8Array.from(lease.match(/../g)!, (s) => parseInt(s, 16)))
  new DataView(b.buffer).setUint32(16, pos, true)
  new Float32Array(b.buffer, 20).set(x)
  return b
}

export function readFrame(data: unknown, lease: string, pos: number) {
  if (!(data instanceof Uint8Array) || data.byteLength !== 276 || pos >= 512)
    throw Error('Expected 276-byte activation inside 512-token window')
  const bytes = data.slice()
  const id = Array.from(bytes.subarray(0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (id !== lease || new DataView(bytes.buffer).getUint32(16, true) !== pos)
    throw Error('Stale or unordered activation')
  const x = new Float32Array(bytes.buffer, 20)
  if (!x.every((n) => Number.isFinite(n) && Math.abs(n) < 1e6))
    throw Error('Invalid activation')
  return x
}
