import '@hydra-mesh/brand/theme.css'
import './style.css'
import {failureCode} from './diagnostics.ts'
import { renderHead, heads } from '@hydra-mesh/brand'
import { detectDevice } from '@hydra-mesh/device-profiler'
import models from './models.json'
import engineURL from './engine.ts?worker&url'
import type { Config } from './engine'

const el = (id: string) => document.getElementById(id) as HTMLInputElement
const num = (id: string) => Number(el(id).value)
const show = (id: string, value: string) => (el(id).textContent = value)
const model = () =>
  models.find(
    (m) => m.model === el('model').value && m.quant === el('quant').value,
  )!
const now = () => performance.now()
const fmt = (n: number, p = 0) => (Number.isFinite(n) ? n.toFixed(p) : '—')
let worker: Worker | undefined
let update: Awaited<ReturnType<typeof renderHead>> | undefined
renderHead(el('head'), heads[1], { computing: false, listening: false }).then(
  (fn) => (update = fn),
)
const caps = await detectDevice()
const gpu = caps.webgpu.status === 'unavailable' ? null : caps.webgpu.value
const jspi = 'Suspending' in WebAssembly
const gpuReady = gpu && jspi
show(
  'device',
  [
    caps.logicalProcessors.status === 'unavailable'
      ? 'CPU'
      : caps.logicalProcessors.value + ' logical cores',
    caps.wasm.simd ? 'WASM SIMD' : 'SIMD unavailable',
    caps.crossOriginIsolated ? 'Isolated' : 'No isolation',
    caps.wasm.threads ? 'Threads enabled' : 'Single thread',
    gpuReady
      ? 'WebGPU · ' + gpu.acceleration
      : 'WebGPU unavailable for this build',
  ].join('   ·   '),
)
if (!caps.wasm.threads) {
  el('threads').value = '1'
  el('threads').max = '1'
}
for (const option of document.querySelectorAll<HTMLOptionElement>(
  '#backend option',
))
  if (+option.value > 0 && !gpuReady) option.disabled = true
function refresh() {
  const select = el('quant')
  const ctx = el('ctx')
  const choices = [2048, 8192, 16384, 32768]
  if (el('model').value === 'Qwen3.5-4B') choices.push(65536, 98304, 131072)
  const selected = ctx.value
  ctx.replaceChildren(
    ...choices.map(
      (n) => new Option(String(n), String(n), false, String(n) === selected),
    ),
  )
  select.replaceChildren(
    ...models
      .filter((m) => m.model === el('model').value)
      .map((m) => new Option(m.quant)),
  )
  estimate()
}
function estimate() {
  const m = model()
  const large = m.bytes > 1e9
  const size = Math.ceil(m.bytes / 1048576)
  const required = Math.ceil(
    size +
      (large ? 2560 : 896) +
      (num('ctx') * (large ? 32768 : 12288)) / 1048576,
  )
  const needsRPC = large && num('ctx') > 32768
  const supported =
    !needsRPC ||
    (num('threads') >= 2 && jspi && caps.wasm.threads && num('backend') <= 0)
  const ok = required <= num('budget') && supported
  show(
    'estimate',
    (large ? 'Experimental 4B · ' : '') +
      size +
      ' MiB artifact · ' +
      required +
      ' MiB estimated admission. ' +
      (!supported
        ? 'Choose automatic or CPU, 2+ threads and an isolated JSPI browser.'
        : !ok
          ? 'Raise budget or reduce context.'
          : needsRPC
            ? '3 local CPU RPC workers. Short prompt only.'
            : 'Budget is advisory.'),
  )
  ;(document.querySelector('#url') as HTMLAnchorElement).href = m.url
  el('start').disabled = !!worker || !ok
  return ok
}
el('model').oninput = refresh
el('settings').oninput = estimate
refresh()
el('erase').onclick = async () => {
  try {
    await (
      await navigator.storage.getDirectory()
    ).removeEntry('hydra-llm-v1', { recursive: true })
    show('status', 'Cache cleared')
  } catch (e) {
    show('status', 'Cache empty or unavailable · ' + e)
  }
}
const results: unknown[] = []
let batchId=0
el('export').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify(
          {
            runtime: 'wllama 4.1.0',
            jspi,
            isolated: caps.crossOriginIsolated,
            wasm: caps.wasm,
            gpu,
            results,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    ),
  )
  a.download = 'hydra-trials.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
function end(status: string) {
  worker?.terminate()
  worker = undefined
  el('stop').onclick = null
  update?.({ computing: false, listening: false })
  show('status', status)
  el('stop').disabled = true
  for (const input of document.querySelectorAll<HTMLInputElement>(
    'form input,form select,form button',
  ))
    input.disabled = false
  estimate()
}

el('settings').onsubmit = (e) => {
  e.preventDefault()
  if (worker || !estimate()) return
  batchId++
  const config: Config = {
    model: model(),
    threads: num('threads'),
    ctx: num('ctx'),
    gpu:
      num('ctx') > 32768
        ? 0
        : num('backend') < 0
          ? gpuReady &&
            gpu.acceleration !== 'software' &&
            gpu.fallback === false &&
            gpu.shaderF16 &&
            gpu.maxStorageBindingBytes >= 134217728
            ? 99
            : 0
          : num('backend'),
    runs: num('runs'),
    file: el('file').files?.[0],
    cold: el('cold').checked,
    budget: num('budget'),
  }
  const url = new URL(engineURL, location.href)
  url.searchParams.set('run', crypto.randomUUID())
  const w = (worker = new Worker(url, { type: 'module' }))
  const times: number[] = []
  const finish = (message: string, status: 'FAIL' | 'PARTIAL') => {
    results.push({
      status,
      batchId,
      code:failureCode(message),
      sha: config.model.sha,
      threads: config.threads,
      gpu: config.gpu,
      ctx: config.ctx,
      budgetMiB: config.budget,
      completed: times.length,
      cancelled: status === 'PARTIAL',
    })
    el('export').disabled = false
    end(message)
  }
  el('stop').onclick = () => finish('Cancelled · worker terminated', 'PARTIAL')
  const start = now()
  update?.({ computing: true, listening: false })
  for (const input of document.querySelectorAll<HTMLInputElement>(
    'form input,form select,form button',
  ))
    input.disabled = true
  el('stop').disabled = false
  for (const id of ['speed', 'first', 'total', 'output']) show(id, '—')
  document.querySelector('progress')!.value = 0
  show('status', 'Opening artifact…')
  w.onerror = (event) => {
    if (worker === w)
      finish(
        'Worker error · ' +
          (event.message || 'Check worker and isolation support'),
        'FAIL',
      )
  }
  w.onmessage = ({ data }) => {
    if (worker !== w) return
    if (data.error) return finish('Failed · ' + data.error, 'FAIL')
    if (data.done)
      return end(
        'Finished in ' +
          fmt((now() - start) / 1000, 1) +
          ' s · worker released',
      )
    if (data.reset)
      for (const id of ['speed', 'first', 'total', 'output']) show(id, '—')
    if (data.status) show('status', data.status)
    if (data.percent != null) {
      document.querySelector('progress')!.value = data.percent
      show('status', 'Reading and verifying · ' + data.percent + '%')
    }
    if (data.text) {
      show('output', data.text)
      show('first', fmt(data.firstMs))
    }
    if (!data.result) return
    const r = data.result
    results.push({ ...r, batchId, budgetMiB: config.budget })
    el('export').disabled = false
    const speed = fmt(r.timings?.predicted_per_second, 1)
    show('speed', speed)
    show('total', fmt(r.totalMs / 1000, 2))
    const row = document.querySelector('tbody')!.insertRow(0)
    for (const entry of [
      r.model + ' ' + r.quant,
      r.backend,
      r.actualThreads,
      r.ctx,
      r.source,
      fmt(r.initMs / 1000, 2),
      fmt(r.firstMs),
      speed,
      r.status,
    ])
      row.insertCell().textContent = entry
    times.push(r.totalMs)
    if (row.parentElement!.children.length > 100)
      row.parentElement!.lastElementChild!.remove()
    const sorted = times.toSorted((a, b) => a - b)
    const rank = (q: number) => fmt(sorted[Math.ceil(sorted.length * q) - 1])
    show(
      'summary',
      'Current batch · ' +
        times.length +
        ' trials · median ' +
        rank(0.5) +
        ' ms · p95 ' +
        rank(0.95) +
        ' ms',
    )
  }
  w.postMessage(config)
}
