/** Public, reproducible measurements. Free text and file names stay out of rows. */
export interface Trial {
  batchId: number
  trial: number
  pass: number
  suite: string
  sha: string
  bytes: number
  model: string
  quant: string
  backend: 'cpu' | 'webgpu'
  actualThreads: number
  threads: number
  workers: number
  gpu: number
  gpuLayers: number
  budgetMiB: number
  ctx: number
  source: 'OPFS' | 'local' | 'network'
  initMs: number
  readMs: number
  firstMs?: number
  totalMs: number
  buffers: readonly string[]
  timings: {
    prompt_n: number
    predicted_n: number
    predicted_per_second: number
    prompt_per_second: number
    cache_n: number
  }
  replayFirstMs?: number
  audio?: { frames: number; worstGapMs: number }
  status: 'PASS' | 'FAIL'
}

export const schema = 'hydra.local/2'
export const fmt = (n: number | undefined, p = 0) =>
  n !== undefined && Number.isFinite(n) ? n.toFixed(p) : '—'

/** Prepare safe text cells. Imported data cannot affect the local trial state. */
export function cells(t: Trial, source: string) {
  return [
    source + ' · ' + t.suite + ' ' + t.batchId + (t.pass ? '.' + t.pass : ''),
    t.model + ' ' + t.quant,
    t.backend + (t.gpuLayers ? ' · ' + t.gpuLayers + ' layers' : ''),
    String(t.actualThreads),
    String(t.ctx),
    t.source,
    fmt(t.readMs / 1000, 2),
    fmt(t.initMs / 1000, 2),
    fmt(t.firstMs),
    fmt(t.timings.predicted_per_second, 1),
    t.status,
  ]
}

/** Check only the displayed fields of a bounded JSON report. Discard its other data. */
export function importedRows(text: string) {
  const data = JSON.parse(text)
  if (data?.schema === 'hydra.stages/1') {
    const {
      model,
      remoteCount,
      generatedTokens,
      ttftMs,
      elapsedMs,
      requests,
      bytes,
      recovery,
    } = data
    if (
      !['stories260K', 'Qwen2.5-0.5B-Instruct'].includes(model) ||
      ![0, 1, 2].includes(remoteCount) ||
      ![generatedTokens, requests, bytes].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      !Number.isFinite(ttftMs) ||
      ttftMs < 0 ||
      !Number.isFinite(elapsedMs) ||
      elapsedMs <= 0 ||
      !generatedTokens ||
      generatedTokens > 512
    )
      throw Error('Invalid room report')
    return {
      stage: true,
      rows: [
        [
          model,
          String(remoteCount + 1),
          String(generatedTokens),
          fmt(ttftMs),
          fmt((1000 * generatedTokens) / elapsedMs, 2),
          String(requests),
          String(bytes),
          recovery ? 'Yes' : 'No',
        ],
      ],
    }
  }
  const rows = data?.results
  if (data?.schema !== schema || !Array.isArray(rows) || rows.length > 10000)
    throw Error(
      'Expected a local benchmark v2 report with at most 10,000 rows.',
    )
  const nonnegative = (n: unknown) =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0
  const label = (v: unknown) =>
    typeof v === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(v)
  const local = rows
    .filter((t) => t?.timings != null)
    .slice(-100)
    .map((t) => {
      if (
        ![t.model, t.quant, t.suite].every(label) ||
        typeof t.timings !== 'object' ||
        Array.isArray(t.timings) ||
        !['OPFS', 'local', 'network'].includes(t.source) ||
        !['cpu', 'webgpu'].includes(t.backend) ||
        !['PASS', 'FAIL'].includes(t.status) ||
        (t.pass != null && ![1, 2].includes(t.pass)) ||
        ![
          t.batchId,
          t.actualThreads,
          t.gpuLayers,
          t.ctx,
          t.readMs,
          t.initMs,
        ].every(nonnegative) ||
        (t.firstMs != null && !nonnegative(t.firstMs)) ||
        (t.timings.predicted_per_second != null &&
          !nonnegative(t.timings.predicted_per_second))
      )
        throw Error('Invalid measurement')
      return cells(t, 'Import')
    })
  return { stage: false, rows: local }
}
