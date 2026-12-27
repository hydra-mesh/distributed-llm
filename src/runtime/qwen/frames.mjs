// Fixed-width, little-endian test frames on one outstanding request per peer.
export function unpack(mode, payload, context = 512) {
  if (!(payload instanceof Uint8Array) || payload.length !== 8208)
    throw Error('Invalid request')
  const bytes = new Uint8Array(payload)
  const i = new DataView(bytes.buffer).getUint32(0, true)
  const x = new Float32Array(bytes.buffer, 16)
  if (!x.every(Number.isFinite)) throw Error('Invalid activation')
  const n = bytes[4]
  if (mode === 'adaptive') {
    const ids = Array.from(bytes.subarray(5, 5 + n))
    if (n === 0 ? i >= context : n !== 8 || i >= 40 || new Set(ids).size !== 8)
      throw Error('Invalid routed frame')
    return { x, i, ids }
  }
  if (mode === 'hybrid') {
    const position = new DataView(bytes.buffer).getUint16(14, true)
    const ids = Array.from(bytes.subarray(5, 5 + n))
    if (position >= 512 || (n !== 0 && n !== 8) || new Set(ids).size !== n)
      throw Error('Invalid hybrid frame')
    return { x, i, ids, position }
  }
  if (mode === 'layers' && n === 0 && i < context) return { x, i, ids: [] }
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

// A change is acknowledged before the next position. A fresh room binds the
// two owners to one model and one split. No speculative execution or retry.
export function change(position, banks) {
  if (
    !Number.isInteger(position) ||
    position < 0 ||
    position >= 512 ||
    !Number.isInteger(banks) ||
    banks < 0 ||
    banks > 20
  )
    throw Error('Invalid hybrid plan')
  return Uint8Array.of(position & 255, position >> 8, banks)
}

export function hybridReceiver() {
  let position = 0,
    banks = 0,
    next = 20,
    changed = false
  return (payload) => {
    if (!(payload instanceof Uint8Array) || position >= 512)
      throw Error('Invalid frame')
    if (payload.length === 3) {
      const pos = payload[0] + 256 * payload[1]
      change(pos, payload[2])
      if (pos !== position || changed || next !== 20 - banks)
        throw Error('Unexpected plan change')
      changed = true
      banks = payload[2]
      next = 20 - banks
      return { banks, position }
    }
    const frame = unpack('hybrid', payload)
    if (frame.position !== position) throw Error('Stale position')
    if (frame.ids.length) {
      if (next >= 20 || frame.i !== next) throw Error('Unexpected expert bank')
      next++
    } else {
      if (next !== 20 || frame.i !== position) throw Error('Unexpected stage')
      position++
      changed = false
      next = 20 - banks
    }
    return frame
  }
}
