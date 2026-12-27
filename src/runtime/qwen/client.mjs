// One disposable worker per owner. The host retains its storage lease and room.
export async function openQwenWorker({
  signal,
  openModel,
  fileOffset,
  split,
  request,
  chooseBanks,
  wasm,
  rank,
  mode,
  layout,
  cache,
}) {
  const file = await openModel()
  if (!(file instanceof Blob)) throw Error('Expected model Blob')
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    type: 'module',
  })
  const stop = new AbortController()
  let pending
  function close(reason = Error('Closed')) {
    if (stop.signal.aborted) return
    signal?.removeEventListener('abort', cancel)
    stop.abort(reason)
    pending?.reject(reason)
    pending = null
    worker.terminate()
  }
  const cancel = () => close(signal.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  function call(data) {
    return new Promise((resolve, reject) => {
      stop.signal.throwIfAborted()
      if (pending) throw Error('Busy')
      pending = { resolve, reject }
      try {
        worker.postMessage(data)
      } catch (e) {
        close(e)
      }
    })
  }
  worker.onerror = (e) => close(Error(e.message))
  worker.onmessage = async ({ data }) => {
    try {
      if (data.error) throw Error(data.error)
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
    fileOffset,
    split,
  })
  return { call, close }
}
