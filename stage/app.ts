import '@hydra-mesh/brand/theme.css'
import workerUrl from './worker.ts?worker&url'
import { joinRoom, type Room } from '@hydra-mesh/peer-network'
import { generate, nonce, serve } from './pipeline'
import models from '../src/models.json'
import { qwenRun, helper } from '../src/bench/qwen'

const el = (id: string) => document.getElementById(id) as HTMLInputElement
const budget = () => Math.floor(Number(el('budget').value) * 1024)
const report = (s: string) => {
  el('status').textContent = s
}
const fail = (e: unknown) =>
  report(e instanceof Error ? e.message : 'Benchmark error')
const qwen = () => el('kind').value === 'qwen'
const qwenBudget = () => Number(el('qwenBudget').value) * 1048576
function source() {
  const file = el('qwenFile').files?.[0]
  if (!file || file.size !== models[0].bytes)
    throw Error('Select the exact Qwen Q4_K_M file.')
  if (
    !el('qwenBudget').checkValidity() ||
    !Number.isSafeInteger(qwenBudget()) ||
    qwenBudget() < 1
  )
    throw Error('Choose a positive whole number of MiB.')
  return file
}
;(document.querySelector('#url') as HTMLAnchorElement).href = models[0].url
el('kind').onchange = () => {
  el('qwenSettings').hidden = !qwen()
  el('storySettings').hidden = qwen()
  el('countLabel').hidden = qwen()
  document.querySelector<HTMLOptionElement>(
    '#mode option[value="2"]',
  )!.disabled = qwen()
  if (qwen() && el('mode').value === '2') el('mode').value = '1'
  el('distribution').hidden = true
  el('story').textContent = el('result').textContent = ''
  el('export').disabled = true
  report('Ready')
  update()
}
const requested = Number(
  new URLSearchParams(location.search).get('participants'),
)
const participants = requested === 2 || requested === 3 ? requested : 0
if (participants) {
  el('mode').value = 'room'
  el('preset').textContent =
    participants +
    ' browsers · join on this device and ' +
    (participants - 1) +
    (participants === 2 ? ' helper.' : ' helpers.')
}
let joining = false
let room: Room | undefined
let disposer: (() => void) | undefined
let current: AbortController | undefined
function connected() {
  return (
    room?.peers
      .filter((p) => p.state === 'connected')
      .map((p) => p.peerId)
      .sort() ?? []
  )
}
function update() {
  el('peers').textContent = room
    ? 'Connected helpers · ' + connected().length
    : 'Offline'
  for (const name of [
    'copy',
    'invite',
    'relay',
    'host',
    'join',
    'kind',
    'qwenFile',
    'qwenBudget',
    'allow',
  ])
    el(name).disabled = joining || !!room || !!current
  el('leave').disabled = !room
  el('stop').disabled = !current
  el('run').disabled =
    joining || !!current || (!!room && qwen() && el('allow').checked)
  for (const id of ['mode', 'count']) el(id).disabled = joining || !!current
}
el('copy').onclick = async () => {
  el('invite').value = nonce() + nonce()
  try {
    await navigator.clipboard.writeText(el('invite').value)
    report('Invitation copied')
  } catch {
    el('invite').select()
    report('Copy the selected invitation manually')
  }
}
el('join').onclick = async () => {
  joining = true
  update()
  try {
    const file = qwen() ? source() : undefined
    const secret = el('invite').value
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(secret),
    )
    const roomId =
      (qwen() ? 'qwen-' : 'stories-') +
      Array.from(new Uint8Array(hash)).join('-')
    const relay = el('relay').value
    room = await joinRoom({
      roomId,
      secret,
      ...(relay ? { signallingUrls: [relay] } : {}),
      ...(el('host').checked ? { iceServers: [] } : {}),
    })
    room.onPeer(update)
    room.onError(fail)
    if (file && el('allow').checked) {
      disposer = helper(room, file, qwenBudget(), report)
      report('Joined as Qwen helper · leave to revoke access')
    } else {
      disposer = file ? undefined : serve(room, report, budget, workerUrl)
      report('Room open · choose All room participants on one coordinator')
    }
    el('mode').value = 'room'
  } catch (e) {
    fail(e)
  } finally {
    joining = false
    update()
  }
}
el('leave').onclick = async () => {
  current?.abort()
  disposer?.()
  try {
    await room?.leave()
    report('Room closed')
  } catch (e) {
    fail(e)
  }
  room = undefined
  update()
}
el('stop').onclick = () => current?.abort()
el('run').onclick = async () => {
  if (current) return
  const mode = el('mode').value
  const targets = mode === 'room' ? connected() : []
  if (mode === 'room' && !targets.length)
    return report('Connect at least one helper')
  if (mode === 'room' && participants && targets.length !== participants - 1)
    return report(
      'This suite requires exactly ' +
        participants +
        ' connected browsers including this one.',
    )
  el('distribution').hidden = true
  current = new AbortController()
  update()
  el('result').textContent = ''
  el('story').textContent = ''
  el('export').disabled = true
  report('Loading shards…')
  try {
    if (qwen()) {
      const result = await qwenRun(
        source(),
        qwenBudget(),
        current.signal,
        room,
        targets,
        (id) => {
          el('story').textContent += id + ' '
        },
      )
      el('result').textContent = JSON.stringify(result, null, 2)
      el('export').disabled = false
      traffic(result)
      result.owners.forEach(({ start, end, weightBytes, kvBytes }, i) =>
        owner(
          i === 0 ? 'Coordinator' : 'Helper ' + i,
          Array.from({ length: end - start }, (_, i) => i + start),
          weightBytes + kvBytes,
          result.computeMs[i],
        ),
      )
      el('shared').textContent =
        'Embedding and projection included on the coordinator.'
      report(
        'Complete · ' +
          ((result.generatedTokens * 1000) / result.elapsedMs).toFixed(2) +
          ' tokens/s including load',
      )
      return
    }
    const result = await generate({
      workerUrl,
      room,
      targets,
      budgetBytes: budget(),
      count: Number(el('count').value),
      workers: mode === '2' ? 2 : 1,
      signal: current.signal,
      onToken: (text, pos) => {
        el('story').textContent = text
        report('Generated ' + (pos + 1) + ' tokens')
      },
    })
    el('result').textContent = JSON.stringify(result, null, 2)
    placement(result)
    el('export').disabled = false
    report(
      (result.recovery ? 'Recovered locally' : 'Complete') +
        ' · ' +
        result.tokensPerSecond.toFixed(1) +
        ' tokens/s including load · ' +
        result.bytes +
        ' bytes exchanged',
    )
  } catch (e) {
    if (current.signal.aborted) report('Cancelled')
    else fail(e)
  } finally {
    current = undefined
    update()
  }
}
el('export').onclick = () => {
  const a = document.createElement('a')
  const metrics = JSON.parse(el('result').textContent!)
  metrics.schema = 'hydra.stages/1'
  metrics.generatedTokens ??= metrics.tokens?.length
  delete metrics.story
  delete metrics.tokens
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(metrics)], { type: 'application/json' }),
  )
  a.download = qwen() ? 'qwen-stages.json' : 'stories260K.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** Activation totals exclude signalling and setup. */
function traffic({
  bytes,
  requests,
  waitMs,
  ttftMs,
}: {
  bytes: number
  requests: number
  waitMs: number
  ttftMs: number
}) {
  el('traffic').textContent = [
    ttftMs.toFixed(1) + ' ms to first token',
    bytes + ' bytes',
    requests + ' round trips',
    waitMs.toFixed(1) + ' ms in remote requests',
  ].join(' · ')
  el('layers').replaceChildren()
  el('distribution').hidden = false
}

/** Draw the observed layer strip for one allocated owner. */
function owner(title: string, ids: number[], allocation: number, ms?: number) {
  const article = document.createElement('article')
  article.style.flexGrow = String(ids.length)
  const name = document.createElement('strong')
  name.textContent = title
  const strip = document.createElement('div')
  for (const id of ids) {
    const cell = document.createElement('span')
    cell.textContent = 'L' + id
    strip.append(cell)
  }
  const memory = document.createElement('small')
  memory.textContent = (allocation / 1024).toFixed(1) + ' KiB weights + KV'
  const compute = document.createElement('small')
  compute.textContent =
    ms === undefined ? 'Interrupted' : ms.toFixed(1) + ' ms compute'
  article.append(name, strip, memory, compute)
  el('layers').append(article)
}

/** Visualize actual allocations, keeping pre-failure owners separate from replay. */
function placement(result: Awaited<ReturnType<typeof generate>>) {
  traffic(result)
  result.trials.forEach(({ ownership, stats }, attempt) => {
    ownership.forEach((group, i) => {
      if (!Array.isArray(group)) return
      const title = attempt
        ? 'Replay'
        : i === 0
          ? 'Coordinator'
          : result.remoteCount
            ? 'Helper ' + i
            : 'Worker ' + (i + 1)
      const ids: number[] = []
      let allocation = 0
      for (const layer of group) {
        if (!layer || typeof layer !== 'object' || !('id' in layer)) continue
        ids.push(Number(layer.id))
        allocation += Number(layer.weightBytes) + Number(layer.kvBytes)
      }
      const details = stats?.[i]
      owner(
        title,
        ids,
        allocation,
        details && typeof details === 'object' && 'computeMs' in details
          ? Number(details.computeMs)
          : undefined,
      )
    })
  })
  el('shared').textContent =
    (result.headBytes / 1024).toFixed(1) +
    ' KiB shared weights on coordinator in addition to the layer totals.'
}
