import type { Room } from '@hydra-mesh/peer-network'
import {
  generateStages,
  newSessionId,
  peerNetwork,
  serveStage,
} from '../distributed/index.js'
import models from '../models.json'

const topic = 'hydra-bench-assign-v1'
const context = 128
let generation = 0
const prompt = [
  151644, 872, 198, 2507, 504, 220, 16, 311, 220, 16, 15, 304, 6364, 13, 151645,
  198, 151644, 77091, 198,
]

/** Bind only a user-selected pinned model to a single coordinator in this room. */
export function helper(
  room: Room,
  source: File,
  budgetBytes: number,
  status: (text: string) => void,
) {
  let owner = ''
  let newest = 0
  let release: (() => void) | undefined
  const off = room.handleRequest(topic, async ({ peerId, data, signal }) => {
    signal.throwIfAborted()
    if (owner && owner !== peerId)
      throw Error('This helper already has a coordinator.')
    if (!data || typeof data !== 'object' || !('session' in data))
      throw Error('Missing assignment.')
    const { session, start, end, generation } = data
    if (
      typeof session !== 'string' ||
      typeof generation !== 'number' ||
      !Number.isSafeInteger(generation) ||
      generation <= newest ||
      generation > 0xffffffff ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !(
        (start === 12 && end === 24) ||
        (start === 8 && end === 16) ||
        (start === 16 && end === 24)
      )
    )
      throw Error('Invalid assignment.')
    release?.()
    release = serveStage({
      source,
      context,
      budgetBytes,
      session,
      start,
      end,
      coordinator: peerId,
      transport: peerNetwork(room),
    })
    newest = generation
    owner = peerId
    status(
      'Serving Qwen layers ' +
        start +
        ' through ' +
        (end - 1) +
        '. Leave to revoke access.',
    )
    return true
  })
  return () => {
    off()
    release?.()
  }
}

/** Reuse the phase-one counting prompt. No filenames or peer identifiers in the report. */
export async function qwenRun(
  source: File,
  budgetBytes: number,
  signal: AbortSignal,
  room: Room | undefined,
  peers: string[],
  onToken: (id: number) => void,
) {
  if (peers.length > 2) throw Error('Use up to two helpers.')
  const session = newSessionId()
  const current = ++generation
  const width = 24 / (1 + peers.length)
  const targets = peers.map((peer, i) => ({
    peer,
    start: (i + 1) * width,
    end: (i + 2) * width,
  }))
  for (const { peer, start, end } of targets) {
    const ok = await room!.request(
      topic,
      { session, start, end, generation: current },
      { target: peer, signal, timeoutMs: 10000 },
    )
    if (ok !== true) throw Error('Helper did not accept the assignment.')
  }
  const { tokens, metrics } = await generateStages({
    source,
    context,
    budgetBytes,
    signal,
    targets,
    session,
    generation: current,
    prompt: [...prompt],
    maxTokens: 16,
    onToken,
    ...(room && targets.length ? { transport: peerNetwork(room) } : {}),
  })
  return {
    ...metrics,
    budgetBytes,
    context,
    promptTokens: prompt.length,
    generatedTokens: tokens.length,
    model: models[0].model,
    sha: models[0].sha,
    quant: models[0].quant,
    backend: 'CPU · WASM + JS',
    remoteCount: targets.length,
  }
}
