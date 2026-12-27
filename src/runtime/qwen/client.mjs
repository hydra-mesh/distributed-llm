// One disposable worker per owner. The host retains its storage lease and room.
export async function openQwenWorker({
  signal,
  openModel,
  quant,
  fileOffset,
  split,
  start,
  end,
  context,
  request,
  chooseBanks,
  wasm,
  rank,
  mode,
  layout,
  cache,
  onToken,
}) {
  const file = await openModel()
  if (!(file instanceof Blob)) throw Error('Expected model Blob')
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    type: 'module',
  })
  const stop = new AbortController()
  let pending
  const queue = []
  function close(reason = Error('Closed')) {
    if (stop.signal.aborted) return
    signal?.removeEventListener('abort', cancel)
    stop.abort(reason)
    pending?.reject(reason)
    pending = null
    for (const task of queue.splice(0)) task.reject(reason)
    worker.terminate()
  }
  const cancel = () => close(signal.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  function call(data) {
    return new Promise((resolve, reject) => {
      stop.signal.throwIfAborted()
      if (pending && !['stats', 'resize'].includes(pending.data.op))
        throw Error('Busy')
      if (queue.length >= 64) throw Error('Worker queue full')
      queue.push({ data, resolve, reject })
      pump()
    })
  }
  // A stats or resize message may still be in flight when an activation arrives.
  function pump() {
    if (pending || !queue.length) return
    pending = queue.shift()
    try {
      worker.postMessage(pending.data)
    } catch (e) {
      close(e)
    }
  }
  worker.onerror = (e) => close(Error(e.message))
  worker.onmessageerror = () => close(Error('Unreadable Qwen worker message'))
  worker.onmessage = async ({ data }) => {
    try {
      if (stop.signal.aborted) return
      if (data.error) throw Error(data.error)
      if (data.token !== undefined) {
        onToken?.(data.token)
        return
      }
      if (data.payload || data.planAt !== undefined) {
        const signal = AbortSignal.any([
          stop.signal,
          AbortSignal.timeout(60000),
        ])
        const timeout = () => close(signal.reason)
        signal.addEventListener('abort', timeout, { once: true })
        try {
          const reply = data.payload
            ? await request(data.payload, signal)
            : await chooseBanks(data.planAt, signal)
          signal.throwIfAborted()
          worker.postMessage({ reply })
        } finally {
          signal.removeEventListener('abort', timeout)
        }
      } else {
        const task = pending
        pending = null
        task.resolve(data.result)
        pump()
      }
    } catch (e) {
      close(e)
    }
  }
  await call({
    op: 'init',
    rank,
    mode,
    layout,
    cache,
    file,
    wasm,
    quant,
    fileOffset,
    split,
    start,
    end,
    context,
  })
  return { call, close }
}
