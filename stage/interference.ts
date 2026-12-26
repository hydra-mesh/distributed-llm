import { joinRoom } from '@hydra-mesh/peer-network'
import { serve, generate } from './pipeline'
import workerUrl from './worker.ts?worker&url'

const size = 16 * 1024 * 1024
const now = () => performance.now()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Same connection carries model activations, an echo and a verified file. */
export async function connect(secret: string, url: string) {
  const room = await joinRoom({
    roomId: 'contention',
    secret,
    iceServers: [],
    signallingUrls: [url],
    waitForPeerMs: 15000,
  })
  const target = room.peers[0].peerId
  serve(
    room,
    () => {},
    () => 2097152,
    workerUrl,
  )
  room.handleRequest('control', ({ data }) => data)
  room.onTransfer((offer) => {
    if (offer.size !== size) return
    let received = 0
    return {
      write(bytes, offset) {
        if (offset !== received) throw Error('Out of order')
        received += bytes.length
      },
      close() {
        if (received !== size) throw Error('Truncated file')
      },
    }
  })
  return async (mode: string) => {
    const signal = AbortSignal.timeout(30000)
    const controlMs: number[] = []
    const intervals: number[] = []
    const start = now()
    let active = true,
      acked = 0,
      fileMs = 0,
      previous = 0,
      firstAcked = 0,
      lastAcked = 0
    const echo = async () => {
      while (active) {
        const id = controlMs.length,
          t = now()
        if (
          (await room.request('control', id, {
            target,
            signal,
            timeoutMs: 2000,
          })) !== id
        )
          throw Error('Bad echo')
        controlMs.push(now() - t)
        await sleep(Math.max(0, 20 - (now() - t)))
      }
    }
    const send = async () => {
      await room.sendFile(
        {
          name: 'synthetic.bin',
          size,
          read: async (_, n) => new Uint8Array(n),
        },
        {
          target,
          signal,
          onProgress: async (bytes) => {
            acked = bytes
            if (mode === 'paced') await sleep(8)
          },
        },
      )
      fileMs = now() - start
      if (acked !== size) throw Error('Missing acknowledgement')
    }
    const steps = async () => {
      try {
        if (mode === 'control') {
          await sleep(1000)
          return
        }
        return await generate({
          workerUrl,
          signal,
          room,
          targets: [target],
          count: 192,
          onToken: (_, pos) => {
            const t = now()
            if (pos) intervals.push(t - previous)
            else firstAcked = acked
            previous = t
            lastAcked = acked
          },
        })
      } finally {
        active = false
      }
    }
    const [result] = await Promise.all([
      steps(),
      mode === 'idle' ? null : echo(),
      ['shared', 'paced'].includes(mode) ? send() : null,
    ])
    if (result?.recovery) throw Error('Recovery')
    return {
      mode,
      tokens: result?.tokens,
      controlMs,
      intervals,
      firstAcked,
      lastAcked,
      fileMs,
      acked,
      ttftMs: result?.ttftMs,
      elapsedMs: result?.elapsedMs,
      activationBytes: result?.bytes,
    }
  }
}
