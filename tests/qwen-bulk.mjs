import assert from 'node:assert/strict'

// Run inside the coordinator tab. Start the transfer after setup so the
// measurements capture contention during model execution.
async function measure({ options, size }) {
  const target = options.targets[0].peer
  const now = () => performance.now()
  const ticks = [],
    rtts = []
  let previous,
    timer,
    transfer,
    start,
    fileMs,
    acked = 0,
    firstAcked,
    lastAcked,
    failed = false
  const transport = {
    ...port,
    async request(...args) {
      const t = now()
      const result = await port.request(...args)
      if (timer !== undefined && args[1].byteLength === 3620)
        rtts.push(now() - t)
      return result
    },
  }
  function onState(state) {
    if (state === 'released') {
      clearInterval(timer)
      timer = undefined
    }
    if (state !== 'allocated') return
    start = previous = now()
    timer = setInterval(() => {
      const t = now()
      ticks.push(t - previous)
      previous = t
    }, 20)
    if (size)
      transfer = room
        .sendFile(
          {
            name: 'synthetic.bin',
            size,
            read: async (_, n) => new Uint8Array(n),
          },
          {
            target,
            signal: AbortSignal.timeout(90000),
            onProgress(bytes) {
              acked = bytes
            },
          },
        )
        .then(
          () => {
            fileMs = now() - start
          },
          () => {
            failed = true
          },
        )
  }
  const { tokens, metrics } = await api.generateStages({
    ...owner,
    ...options,
    transport,
    onState,
    onToken() {
      firstAcked ??= acked
      lastAcked = acked
    },
  })
  await transfer
  if (failed || acked !== size) throw Error('Transfer not acknowledged')
  rtts.sort((a, b) => a - b)
  return {
    tokens,
    metrics,
    firstAcked,
    lastAcked,
    acked,
    fileMs,
    maxTickMs: Math.max(...ticks),
    responses: rtts.length,
    p95RequestMs: rtts[Math.ceil(rtts.length * 0.95) - 1],
  }
}

export async function compareBulk({
  host,
  helper,
  opts,
  targets,
  reference,
  reset,
  snapshot,
}) {
  const bytes = 128 * 1024 * 1024
  await helper.evaluate((size) => {
    window.completed = 0
    room.onTransfer((offer) => {
      if (offer.size !== size) return
      let received = 0
      return {
        write(chunk, offset) {
          if (offset !== received) throw Error('Out of order')
          received += chunk.length
        },
        close() {
          if (received !== size) throw Error('Incomplete file')
          window.completed++
        },
      }
    })
  }, bytes)
  const rows = []
  for (const size of [0, bytes, bytes, 0]) {
    reset()
    const options = { ...opts, targets, generation: rows.length + 2 }
    const row = await host.evaluate(measure, { options, size })
    row.pss = snapshot()
    assert.deepEqual(row.tokens, reference)
    assert.equal(row.responses, 34)
    if (size)
      assert.ok(row.lastAcked > row.firstAcked, 'No overlap with decode')
    rows.push(row)
  }
  assert.equal(await helper.evaluate(() => window.completed), 2)
  return rows
}
