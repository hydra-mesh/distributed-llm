// Token and merge arrays are byte-identical across the verified variants.
import { qwen36Profile, qwen36Quants } from '../advisor/qwen36.ts'
const headerBytes = 10990048
const headerDigests = new Set(
  qwen36Quants.map((q) => qwen36Profile(q).model.headerSHA256),
)
const normalTokens = 248044
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

// GPT-2 byte alphabet. Non-printable bytes use consecutive code points from 256.
let next = 256
const symbols = Array.from({ length: 256 }, (_, b) =>
  String.fromCharCode(
    (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174 ? b : next++,
  ),
)
const bytes = new Map(symbols.map((s, i) => [s, i]))
// Qwen35 pre-tokenizer, as in llama.cpp 3bc92c89, src/llama-vocab.cpp.
const piece =
  /'(?:s|t|re|ve|m|ll|d)|[^\r\n\p{L}\p{N}]?[\p{L}\p{M}]+|\p{N}| ?[^\s\p{L}\p{M}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu

/** Read only the pinned GGUF header from the coordinator's verified shared part.
 * Retain the returned tokenizer across requests. No model or network access on helpers.
 */
export async function qwen36Tokenizer(shared: Blob) {
  if (!(shared instanceof Blob) || shared.size < headerBytes)
    throw Error('Missing Qwen3.6 header')
  const header = await shared.slice(0, headerBytes).arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', header))
  if (
    !headerDigests.has(
      Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''),
    )
  )
    throw Error('Unexpected Qwen3.6 header')
  const view = new DataView(header)
  function strings(start: number, n: number) {
    let pos = start
    return Array.from({ length: n }, () => {
      const size = Number(view.getBigUint64(pos, true))
      const s = decoder.decode(new Uint8Array(header, pos + 8, size))
      pos += 8 + size
      return s
    })
  }
  // Offsets point past each string array's GGUF type and count. The first
  // 248044 entries are normal tokens. Control and padding IDs follow.
  const tokens = strings(2072, normalTokens)
  const ids = new Map(tokens.map((s, i) => [s, i]))
  const ranks = new Map(strings(5848804, 247587).map((s, i) => [s, i]))

  function encode(text: string) {
    if (typeof text !== 'string' || text.length > 1048576)
      throw RangeError('Expected at most 1048576 UTF-16 code units')
    const result: number[] = []
    for (const [part] of text.matchAll(piece)) {
      const parts = Array.from(encoder.encode(part), (b) => symbols[b])
      if (parts.length > 4096)
        throw RangeError('Qwen3.6 input piece exceeds 4096 bytes')
      // Apply the highest-priority pair left-to-right before the next rank.
      while (parts.length > 1) {
        let best = Infinity,
          index = -1
        for (let i = 0; i < parts.length - 1; i++) {
          const rank = ranks.get(parts[i] + ' ' + parts[i + 1])
          if (rank !== undefined && rank < best) {
            best = rank
            index = i
          }
        }
        if (index < 0) break
        const a = parts[index],
          b = parts[index + 1]
        let end = 0
        for (let i = 0; i < parts.length; i++) {
          if (parts[i] === a && parts[i + 1] === b) {
            parts[end++] = a + b
            i++
          } else parts[end++] = parts[i]
        }
        parts.length = end
      }
      for (const s of parts) {
        const id = ids.get(s)
        if (id === undefined) throw Error('Missing Qwen3.6 token')
        if (result.length >= 131072)
          throw RangeError('Qwen3.6 token limit exceeded')
        result.push(id)
      }
    }
    return result
  }

  // The host alone inserts control IDs. User text always uses ordinary BPE.
  function chat(text: string) {
    if (typeof text !== 'string') throw TypeError('Expected user text')
    const prompt = [
      248045,
      ...encode('user\n' + text),
      248046,
      198,
      248045,
      74455,
      198,
      248068,
      271,
      248069,
      271,
    ]
    if (prompt.length >= 131072) throw RangeError('No Qwen3.6 output space')
    return prompt
  }

  /** Append only to trusted token history returned by this tokenizer and
   * a completed assistant turn. Untrusted transcript text always goes through BPE. */
  function nextTurn(
    previous: readonly number[],
    answer: { tokens: readonly number[]; finishReason: string },
    text: string,
  ) {
    if (
      !Array.isArray(previous) ||
      !previous.length ||
      !Array.isArray(answer?.tokens) ||
      answer.finishReason !== 'stop' ||
      previous.length + answer.tokens.length >= 131072 ||
      Array.from(previous).some(
        (i) => !Number.isInteger(i) || i < 0 || i >= 248320,
      ) ||
      Array.from(answer.tokens).some(
        (i) => !Number.isInteger(i) || i < 0 || i >= normalTokens,
      )
    )
      throw RangeError('Invalid or unfinished Qwen3.6 history')
    const prompt = previous.concat(answer.tokens, 248046, 198, chat(text))
    if (prompt.length >= 131072) throw RangeError('No Qwen3.6 output space')
    return prompt
  }

  // Decode the entire output at once so UTF-8 bytes split across tokens join.
  function decode(input: readonly number[]) {
    const out: number[] = []
    for (const id of input) {
      if (!Number.isInteger(id) || id < 0 || id >= 248320)
        throw RangeError('Invalid token ID')
      if (id >= normalTokens) continue
      for (const s of tokens[id]) out.push(bytes.get(s)!)
    }
    return decoder.decode(Uint8Array.from(out))
  }
  return { encode, chat, decode, nextTurn }
}
