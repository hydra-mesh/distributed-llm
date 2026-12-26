import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'

/** Independently implement the historical speaker-free normalization protocol. */
export async function pilotCounts(page, base) {
  const sources = {
    C2E012: '5ca519cfa24240b7766e280cbf89c4265a325ce67ffe3ffff93b76ad862f6fc6',
    C1E114: '5d32deae3df6b932df2fa5be17620d60abee6991a2e1ffb647b614b8feebed98',
  }
  const counts = []
  for (const [episode, sha] of Object.entries(sources)) {
    const path = resolve(base, episode + '.json')
    if (!existsSync(path)) continue
    const bytes = readFileSync(path)
    if (createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('Wrong source digest')
    const { TURNS } = JSON.parse(bytes)
    const text = TURNS.flatMap((turn) => turn.UTTERANCES)
      .join(' ')
      .replace(/\[[^\]]*\]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
    const tokens = await page.evaluate((s) => lab.count(s), text)
    counts.push({ episode, sha, words: text.split(' ').length, turns: TURNS.length, tokens })
  }
  return counts
}
