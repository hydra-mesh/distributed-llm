import '@hydra-mesh/brand/theme.css'
import workerUrl from './worker.ts?worker&url'
import { joinRoom, type Room } from '@hydra-mesh/peer-network'
import { generate, nonce, serve } from './pipeline'

const el = (id: string) => document.getElementById(id) as HTMLInputElement
const budget = () => Math.floor(Number(el('budget').value) * 1024)
const report = (s: string) => {
  el('status').textContent = s
}
const fail = (e: unknown) =>
  report(e instanceof Error ? e.message : 'Benchmark error')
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
  for (const name of ['copy', 'invite', 'relay', 'host', 'join'])
    el(name).disabled = !!room || !!current
  el('leave').disabled = !room
  el('stop').disabled = !current
  el('run').disabled = !!current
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
  el('join').disabled = true
  try {
    const secret = el('invite').value
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(secret),
    )
    const roomId = 'stories-' + Array.from(new Uint8Array(hash)).join('-')
    const relay = el('relay').value
    room = await joinRoom({
      roomId,
      secret,
      ...(relay ? { signallingUrls: [relay] } : {}),
      ...(el('host').checked ? { iceServers: [] } : {}),
    })
    room.onPeer(update)
    room.onError(fail)
    disposer = serve(room, report, budget, workerUrl)
    report('Room open · choose All room participants on one coordinator')
    el('mode').value = 'room'
  } catch (e) {
    fail(e)
  } finally {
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
  current = new AbortController()
  update()
  el('result').textContent = ''
  el('story').textContent = ''
  el('export').disabled = true
  report('Loading shards…')
  try {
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
  a.href = URL.createObjectURL(
    new Blob([el('result').textContent ?? ''], { type: 'application/json' }),
  )
  a.download = 'stories260K.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
