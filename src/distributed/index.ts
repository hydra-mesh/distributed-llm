import { estimateStage, StageError, vocab, type Range } from './model.ts'
import {
  activation,
  checkTransport,
  admit,
  bounded,
  check,
  endpoint,
  identity,
  packet,
  type Owner,
} from './endpoint.ts'
import type { InferenceTransport } from './transport.ts'
export { serveStage, newSessionId, type Owner } from './endpoint.ts'
export { estimateStage, StageError, modelDigest, type Range } from './model.ts'
export * from './transport.ts'

export type StageState = 'validated' | 'allocated' | 'running' | 'released'
export interface StageOptions extends Omit<Owner, 'start' | 'end'> {
  session: string
  generation: number
  targets?: readonly (Range & { peer: string })[]
  transport?: InferenceTransport
  prompt: readonly number[]
  maxTokens: number
  /** Per-stage activation deadline in milliseconds. Defaults to 10000. */
  stepTimeoutMs?: number
  signal?: AbortSignal
  onToken?: (id: number) => void
  /** Synchronous lifecycle observation. Do not retain or publish private prompt data. */
  onState?: (state: StageState) => void
  /** Optional committed output to replay and verify before resuming the stream. */
  replay?: readonly number[]
}

/** Validate placement and the entire prefill/decode window before spawning a worker. */
export function validateStages(options: StageOptions) {
  const {
    session,
    generation,
    targets = [],
    context,
    prompt,
    maxTokens,
    replay = [],
  } = options ?? {}
  identity(session)
  for (const key of Object.keys(options))
    if (
      ![
        'session',
        'generation',
        'targets',
        'transport',
        'prompt',
        'maxTokens',
        'stepTimeoutMs',
        'signal',
        'onToken',
        'onState',
        'replay',
        'source',
        'context',
        'budgetBytes',
      ].includes(key)
    )
      throw new StageError('configuration', 'Unknown stage option ' + key)
  if (
    !Number.isInteger(context) ||
    context < 1 ||
    context > 32768 ||
    !Number.isInteger(generation) ||
    generation < 1 ||
    generation > 0xffffffff ||
    !Array.isArray(targets) ||
    targets.length > 23 ||
    (targets.length && !options.transport) ||
    !Array.isArray(prompt) ||
    !prompt.length ||
    !Array.isArray(replay) ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    prompt.length + maxTokens > context ||
    replay.length > maxTokens ||
    (options.onState !== undefined && typeof options.onState !== 'function') ||
    (options.onToken !== undefined && typeof options.onToken !== 'function')
  )
    throw new StageError(
      'configuration',
      'Invalid generation, transport or context window',
    )
  if (
    options.stepTimeoutMs !== undefined &&
    (!Number.isInteger(options.stepTimeoutMs) ||
      options.stepTimeoutMs < 1 ||
      options.stepTimeoutMs > 60000)
  )
    throw new StageError(
      'configuration',
      'Invalid stepTimeoutMs, expected 1–60000',
    )
  if (options.transport !== undefined) checkTransport(options.transport)
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal))
    throw new StageError('configuration', 'Invalid abort signal')
  if (replay.slice(0, -1).some((id) => id === 151645 || id === 151643))
    throw new StageError('configuration', 'Replay continues past end token')
  for (const list of [prompt, replay])
    for (const id of list)
      if (!Number.isInteger(id) || id < 0 || id >= vocab)
        throw new StageError('configuration', 'Invalid token ID')
  const peers = new Set<string>()
  const local = {
    ...options,
    start: 0,
    end: targets.length ? targets[0]?.start : 24,
  }
  const owners = [admit(local, true)]
  for (const target of targets) {
    if (
      !target ||
      target.start !== owners.at(-1)!.end ||
      typeof target.peer !== 'string' ||
      !target.peer ||
      peers.has(target.peer)
    )
      throw new StageError(
        'configuration',
        'Expected contiguous ranges and distinct owners',
      )
    peers.add(target.peer)
    owners.push(estimateStage(target, context))
  }
  if (owners.at(-1)!.end !== 24)
    throw new StageError('configuration', 'Incomplete Qwen coverage')
  return owners
}

/** Greedy Qwen2.5 0.5B Q4_K_M decoding. Never substitute a different model or plan. */
export async function generateStages(options: StageOptions) {
  const plans = validateStages(options)
  const { session, generation, transport, onToken, onState, maxTokens } =
    options
  const stepTimeoutMs = options.stepTimeoutMs ?? 10000
  const prompt = [...options.prompt],
    replay = [...(options.replay ?? [])]
  const targets = (options.targets ?? []).map((t) => t.peer)
  const control = new AbortController()
  const signal = options.signal
    ? AbortSignal.any([options.signal, control.signal])
    : control.signal
  const now = () => performance.now()
  const start = now()
  const config = { ...options, ...plans[0] }
  signal.throwIfAborted()
  onState?.('validated')
  const local = endpoint(config, true, signal)
  const metrics = {
    owners: plans.map(({ spans, coordinator, ...rest }) => rest),
    computeMs: plans.map(() => 0),
    loadMs: 0,
    ttftMs: 0,
    elapsedMs: 0,
    waitMs: 0,
    requests: 0,
    bytes: 0,
    steps: 0,
    replayMs: 0,
    firstNewMs: null as number | null,
    stepTimeoutMs,
    serializationMs: 0,
  }
  const tokens: number[] = []
  let off: (() => void) | undefined
  async function send(i: number, pos: number, x?: Float32Array) {
    signal.throwIfAborted()
    const before = now()
    const data = packet(session, generation, plans[i + 1], pos, x)
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(x ? stepTimeoutMs : 60000),
    ])
    const sent = now()
    const reply = await bounded(
      transport!.request(targets[i], data, deadline),
      deadline,
    )
    const received = now()
    check(
      reply instanceof Uint8Array &&
        reply.length === data.length + (x ? 8 : 0) &&
        data.subarray(0, 36).every((v, j) => reply[j] === v),
    )
    if (!x) return
    const ms = new DataView(reply.buffer, reply.byteOffset).getFloat64(
      data.length,
      true,
    )
    check(Number.isFinite(ms) && ms >= 0)
    const next = activation(reply.subarray(0, data.length))
    metrics.computeMs[i + 1] += ms
    metrics.requests++
    metrics.bytes += data.length + reply.length
    metrics.waitMs += received - sent
    metrics.serializationMs += sent - before + now() - received
    return next
  }
  try {
    off = transport?.disconnected((peer) => {
      if (targets.includes(peer))
        control.abort(
          new StageError(
            'unavailable',
            'Stage left. Replace and replay committed IDs',
          ),
        )
    })
    await Promise.all([
      bounded(
        local.load(),
        AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      ),
      ...targets.map((_, i) => send(i, 0)),
    ])
    metrics.loadMs = now() - start
    onState?.('allocated')
    for (let pos = 0; tokens.length < maxTokens; pos++) {
      signal.throwIfAborted()
      const before = now()
      let x = await bounded(
        local.apply(prompt[pos] ?? tokens.at(-1)!, pos),
        AbortSignal.any([signal, AbortSignal.timeout(stepTimeoutMs)]),
      )
      metrics.computeMs[0] += now() - before
      for (let i = 0; i < targets.length; i++) x = (await send(i, pos, x))!
      if (!metrics.steps) onState?.('running')
      metrics.steps++
      if (pos < prompt.length - 1) continue
      const finish = now()
      const id = await bounded(
        local.finish(x),
        AbortSignal.any([signal, AbortSignal.timeout(stepTimeoutMs)]),
      )
      metrics.computeMs[0] += now() - finish
      signal.throwIfAborted()
      if (!tokens.length) metrics.ttftMs = now() - start
      if (tokens.length < replay.length) {
        if (replay[tokens.length] !== id)
          throw new StageError('diverged', 'Replay token mismatch')
        metrics.replayMs = now() - start - metrics.loadMs
      } else {
        metrics.firstNewMs ??= now() - start
        onToken?.(id)
      }
      tokens.push(id)
      signal.throwIfAborted()
      if (id === 151645 || id === 151643) break
    }
    metrics.elapsedMs = now() - start
    return { tokens, metrics }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof StageError) throw error
    throw new StageError(
      'unavailable',
      'Stage failed or timed out. Use a fresh generation and replay',
    )
  } finally {
    control.abort()
    local.dispose()
    off?.()
    await Promise.allSettled(
      targets.map(async (peer, i) => {
        const timeout = AbortSignal.timeout(1000)
        await bounded(
          transport!.request(
            peer,
            packet(session, generation, plans[i + 1], 1),
            timeout,
          ),
          timeout,
        )
      }),
    )
    onState?.('released')
  }
}
export * from './ranges.ts'
export * from './planner.ts'
