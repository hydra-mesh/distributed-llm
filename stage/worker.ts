import { layer } from './model'
import { frame, readFrame } from './frame'

let blocks: Awaited<ReturnType<typeof layer>>[] = []
let lease = '',
  position = 0,
  computeMs = 0

self.onmessage = async ({ data }) => {
  if (data instanceof Uint8Array) {
    const x = readFrame(data, lease, position)
    const start = performance.now()
    for (const block of blocks) block.apply(x, position)
    computeMs += performance.now() - start
    self.postMessage(frame(lease, position++, x))
  } else if (data === 'stats') {
    self.postMessage({ position, computeMs })
  } else {
    lease = data.lease
    blocks = await Promise.all(
      Array.from({ length: data.end - data.begin }, (_, i) =>
        layer(i + data.begin),
      ),
    )
    self.postMessage(
      blocks.map(({ id, weightBytes, kvBytes }) => ({
        id,
        weightBytes,
        kvBytes,
      })),
    )
  }
}
