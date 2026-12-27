// Fixed-width, little-endian test frames on one outstanding request per peer.
export function unpack(mode, payload) {
  if (!(payload instanceof Uint8Array) || payload.length !== 8208)
    throw Error('Invalid request')
  const bytes = new Uint8Array(payload)
  const i = new DataView(bytes.buffer).getUint32(0, true)
  const x = new Float32Array(bytes.buffer, 16)
  if (!x.every(Number.isFinite)) throw Error('Invalid activation')
  const n = bytes[4]
  if (mode === 'layers' && n === 0 && i < 512) return { x, i, ids: [] }
  const ids = Array.from(bytes.subarray(5, 5 + n))
  if (
    mode !== 'experts' ||
    i >= 40 ||
    n < 1 ||
    n > 8 ||
    new Set(ids).size !== n ||
    ids.some((id) => id % 2 !== 1)
  )
    throw Error('Invalid expert selection')
  return { x, i, ids }
}
// A layer operates in place on the received vector. Its view starts after
// the request header. Never include the header in the reply.
export function response(x) {
  if (x.length !== 2048 || !x.every(Number.isFinite))
    throw Error('Invalid activation')
  return new Uint8Array(x.buffer, x.byteOffset, x.byteLength).slice()
}
