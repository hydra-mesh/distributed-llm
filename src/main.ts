import '@hydra-mesh/brand/theme.css'
import './style.css'
import { renderHead, heads } from '@hydra-mesh/brand'
import { detectDevice } from '@hydra-mesh/device-profiler'
import { failureCode } from './diagnostics.ts'
import models from './models.json'
import { run, type Batch } from './bench/run'
import { cells, fmt, importedRows, schema, type Trial } from './bench/report'
import { save, storage, type Monitor } from './bench/artifacts'

const el = (id: string) => document.getElementById(id) as HTMLInputElement
const num = (id: string) => Number(el(id).value)
const show = (id: string, value: string) => (el(id).textContent = value)
const status = (text: string) => show('status', text)
const model = () =>
  models.find(
    (m) => m.model === el('model').value && m.quant === el('quant').value,
  )!
const file = () => el('file').files?.[0]
const progress = document.querySelector('progress')!
const results: object[] = []
let batchId = 0
let controller: AbortController | undefined
let update: Awaited<ReturnType<typeof renderHead>> | undefined
renderHead(el('head'), heads[1], { computing: false, listening: false })
  .then((fn) => (update = fn))
  .catch(() => (el('head').hidden = true))

const hints: Record<string, string> = {
  local: '',
  compare:
    'CPU runs first, followed by full GPU offload. Both use the same scene.',
  cache:
    'Two loads from browser storage. The first downloads on a miss. Import or detach local files first.',
  recovery:
    'Interrupt after first text, dispose the session, reload and replay the scene.',
  context:
    'Process a repeated synthetic prefix. Large contexts may take several minutes.',
  concurrent:
    'Mix four synthetic 48 kHz channels every 20 ms in another worker. No microphone access.',
}

const jspi = 'Suspending' in WebAssembly
let gpuReady = false
let threaded = false
let measured = false
let capabilities = {
  isolated: crossOriginIsolated,
  jspi,
  simd: false,
  threaded,
  gpuReady,
}

/** Probe without fetching a model. Keep device identifiers out of exports. */
async function probe() {
  el('probe').disabled = true
  measured = false
  el('start').disabled = true
  try {
    const caps = await detectDevice()
    const gpu = caps.webgpu.status === 'unavailable' ? null : caps.webgpu.value
    threaded = caps.wasm.threads
    gpuReady = !!(
      gpu &&
      jspi &&
      gpu.shaderF16 &&
      gpu.fallback !== true &&
      gpu.acceleration !== 'software'
    )
    capabilities = {
      isolated: crossOriginIsolated,
      jspi,
      simd: caps.wasm.simd,
      threaded,
      gpuReady,
    }
    show(
      'device',
      [
        caps.logicalProcessors.status === 'unavailable'
          ? 'CPU'
          : caps.logicalProcessors.value + ' logical cores',
        caps.wasm.simd ? 'WASM SIMD' : 'SIMD unavailable',
        crossOriginIsolated ? 'Isolated' : 'No isolation',
        threaded ? 'Threads enabled' : 'Single thread',
        gpuReady
          ? 'WebGPU · ' + gpu?.acceleration
          : 'WebGPU unavailable for this build',
      ].join('   ·   '),
    )
    if (!threaded) el('threads').value = '1'
    el('threads').max = threaded ? '32' : '1'
    for (const option of document.querySelectorAll<HTMLOptionElement>(
      '#backend option',
    ))
      if (+option.value > 0) option.disabled = !gpuReady
    measured = true
  } catch {
    show('device', 'Could not measure this browser. Check device to retry.')
  } finally {
    el('probe').disabled = false
    estimate()
    void cacheStatus()
  }
}

/** Update only the selected artifact, even after rapid model changes. */
let inspection = 0
async function cacheStatus() {
  const request = ++inspection
  const m = model()
  el('erase').disabled = true
  el('importModel').disabled = true
  el('clear').disabled = !file() || !!controller
  let message = 'Cache unavailable · choose a temporary GGUF'
  try {
    const available = (await storage.capabilities()).available
    const artifact = available ? await storage.stat(m.sha) : undefined
    if (request !== inspection || controller) return
    if (available) {
      message = artifact
        ? artifact.state === 'available'
          ? 'Cached · ' + artifact.activeLeases + ' open handles'
          : 'Incomplete cache entry'
        : 'Not cached'
      el('erase').disabled = !artifact || !!artifact.activeLeases
      el('importModel').disabled = !file() || !!artifact
    }
  } catch {
    /* Temporary files remain usable without OPFS. */
  }
  if (request === inspection && !controller)
    show('cache', (file() ? 'Temporary GGUF selected · ' : '') + message)
}

/** Rebuild model-dependent options before reading the selected quantization. */
function refresh() {
  const choices = [2048, 8192, 16384, 32768]
  if (el('model').value === 'Qwen3.5-4B') choices.push(65536, 98304, 131072)
  const selected = el('ctx').value
  el('ctx').replaceChildren(
    ...choices.map(
      (n) => new Option(String(n), String(n), false, String(n) === selected),
    ),
  )
  el('quant').replaceChildren(
    ...models
      .filter((m) => m.model === el('model').value)
      .map((m) => new Option(m.quant)),
  )
  estimate()
  void cacheStatus()
}

/** Screen likely memory and runtime conflicts before any large request. */
function estimate() {
  const m = model()
  if (!m) return false
  const suite = el('suite').value
  show('hint', hints[suite])
  const large = m.bytes > 1e9
  const size = Math.ceil(m.bytes / 1048576)
  const required = Math.ceil(
    size +
      (large ? 2560 : 896) +
      (num('ctx') * (large ? 32768 : 12288)) / 1048576,
  )
  const rpc = num('ctx') > 32768
  const block =
    suite === 'cache' && file()
      ? 'Detach the temporary file.'
      : (num('backend') > 0 || suite === 'compare') && !gpuReady
        ? 'Requires a WebGPU adapter with JSPI and shader-f16.'
        : rpc &&
            !(num('threads') >= 2 && jspi && threaded && num('backend') <= 0)
          ? 'Choose automatic or CPU, 2+ threads and an isolated JSPI browser.'
          : required > num('budget')
            ? 'Raise budget or reduce context.'
            : ''
  show(
    'estimate',
    (large ? 'Experimental 4B · ' : '') +
      size +
      ' MiB artifact · ' +
      required +
      ' MiB estimated admission. ' +
      (block || (rpc ? '3 extra CPU workers.' : 'Budget is advisory.')),
  )
  ;(document.querySelector('#url') as HTMLAnchorElement).href = m.url
  el('start').disabled = !!controller || !measured || !!block
  el('backend').disabled = !!controller || suite === 'compare'
  return !el('start').disabled
}

/** Append one comparison row and cap the live table independently from exports. */
function display(values: string[], stage = false) {
  const body = document.querySelector<HTMLTableSectionElement>(
    stage ? '#stageRows' : 'tbody',
  )!
  const row = body.insertRow(0)
  for (const value of values) row.insertCell().textContent = value
  if (body.rows.length > 100) body.lastElementChild!.remove()
}

function record(row: Trial, times: number[]) {
  results.push(row)
  el('export').disabled = false
  display(cells(row, 'Local'))
  show('speed', fmt(row.timings.predicted_per_second, 1))
  show('total', fmt(row.totalMs / 1000, 2))
  const used =
    row.timings.prompt_n + row.timings.cache_n + row.timings.predicted_n
  const memory = row.buffers.map((line) =>
    Number(line.match(/([\d.]+) MiB/)?.[1]),
  )
  show(
    'usage',
    [
      used + ' / ' + row.ctx + ' tokens',
      memory.length
        ? fmt(
            memory.reduce((a, b) => a + b, 0),
            1,
          ) + ' MiB reported buffers'
        : 'Buffers unavailable',
      row.audio &&
        row.audio.frames +
          ' audio frames · longest gap ' +
          fmt(row.audio.worstGapMs) +
          ' ms',
      row.replayFirstMs !== undefined &&
        'Replay to first text ' + fmt(row.replayFirstMs) + ' ms',
    ]
      .filter(Boolean)
      .join(' · '),
  )
  times.push(row.totalMs)
  const sorted = times.toSorted((a, b) => a - b)
  const rank = (q: number) => fmt(sorted[Math.ceil(sorted.length * q) - 1])
  show(
    'summary',
    'Current pass · ' +
      times.length +
      ' trials · median ' +
      rank(0.5) +
      ' ms · p95 ' +
      rank(0.95) +
      ' ms',
  )
}

/** Serialize user actions until every worker and storage lease is released. */
async function task(
  action: (monitor: Monitor) => Promise<string>,
  batch?: Batch,
) {
  if (controller) return
  const { signal } = (controller = new AbortController())
  const bytes = model().bytes
  inspection++
  update?.({ computing: true, listening: false })
  for (const input of document.querySelectorAll<HTMLInputElement>(
    'form input,form select,form button,#probe',
  ))
    input.disabled = true
  el('stop').disabled = false
  el('stop').focus({ preventScroll: true })
  progress.value = 0
  status('Opening artifact…')
  try {
    const result = await action({
      signal,
      status,
      progress: (done) => (progress.value = Math.floor((done * 100) / bytes)),
    })
    signal.throwIfAborted()
    status(result)
  } catch (error) {
    const message = signal.aborted
      ? 'Cancelled · resources released'
      : 'Failed · ' + String(error)
    status(message)
    if (batch) {
      results.push({
        batchId,
        suite: batch.suite,
        sha: batch.model.sha,
        threads: batch.threads,
        gpu: batch.gpu,
        ctx: batch.ctx,
        budgetMiB: batch.budgetMiB,
        status: signal.aborted ? 'PARTIAL' : 'FAIL',
        code: failureCode(message),
      })
      el('export').disabled = false
    }
  } finally {
    controller = undefined
    update?.({ computing: false, listening: false })
    el('stop').disabled = true
    for (const input of document.querySelectorAll<HTMLInputElement>(
      'form input,form select,form button,#probe',
    ))
      input.disabled = false
    estimate()
    void cacheStatus()
    if (
      document.activeElement === document.body ||
      document.activeElement === el('stop')
    )
      el('start').focus({ preventScroll: true })
  }
}

el('model').oninput = refresh
el('settings').oninput = estimate
el('quant').oninput = el('file').oninput = () => void cacheStatus()
el('suite').oninput = () => {
  if (el('suite').value === 'compare') el('backend').value = '99'
  else if (!gpuReady && num('backend') > 0) el('backend').value = '-1'
}
el('probe').onclick = probe
el('stop').onclick = () => {
  status('Cancelled · releasing resources…')
  controller?.abort()
}
el('clear').onclick = () => {
  el('file').value = ''
  estimate()
  void cacheStatus()
}
el('erase').onclick = () =>
  task(async () => {
    el('stop').disabled = true
    status('Removing the selected cached model…')
    await storage.remove(model().sha)
    return 'Selected cache entry removed'
  })
el('importModel').onclick = () =>
  task(async (monitor) => {
    status('Importing and verifying…')
    await save(model(), file()!, monitor)
    el('file').value = ''
    return 'Verified model cached · temporary file detached'
  })

el('settings').onsubmit = (event) => {
  event.preventDefault()
  if (!estimate()) return
  const batch: Batch = {
    model: model(),
    file: file(),
    gpu: num('backend'),
    threads: num('threads'),
    budgetMiB: num('budget'),
    ctx: num('ctx'),
    runs: num('runs'),
    batchId: ++batchId,
    suite: el('suite').value,
  }
  void task(async (monitor) => {
    const start = performance.now()
    const times: number[] = []
    for (const id of ['speed', 'first', 'total', 'output', 'usage'])
      show(id, '—')
    await run(batch, {
      ...monitor,
      text(content, firstMs) {
        show('output', content)
        show('first', fmt(firstMs))
      },
      record: (row) => {
        if (row.trial === 1) times.length = 0
        record(row, times)
      },
    })
    return (
      'Finished in ' +
      fmt((performance.now() - start) / 1000, 1) +
      ' s · resources released'
    )
  }, batch)
}

el('export').onclick = () => {
  const a = document.createElement('a')
  const json = JSON.stringify({
    schema,
    runtime: 'wllama 4.1.0',
    ...capabilities,
    results,
  })
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  a.download = 'hydra-trials.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
el('import').onclick = () => el('report').click()
el('report').onchange = async () => {
  const input = el('report')
  const report = input.files?.[0]
  if (!report) return
  input.value = ''
  try {
    if (report.size > 32 * 1024 * 1024) throw Error()
    const { rows, stage } = importedRows(await report.text())
    if (stage) el('importedStages').hidden = false
    rows.forEach((values) => display(values, stage))
    show(
      'reportStatus',
      rows.length + ' imported trials shown · latest 100 rows retained',
    )
  } catch {
    show(
      'reportStatus',
      'Choose local v2 or room v1 JSON up to 32 MiB and 10,000 rows.',
    )
  }
}

refresh()
void probe()
