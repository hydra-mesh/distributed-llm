import { createModelStorage } from '@hydra-mesh/distributed-llm/storage'

/**
 * Minimal file-storage consumer, for an isolated disposable test origin.
 * Provide a local GGUF File and its trusted, lowercase SHA-256.
 */
export async function consume(file, sha256) {
  const storage = createModelStorage()
  if (!(await storage.capabilities()).available) throw Error('OPFS unavailable')
  if (await storage.stat(sha256)) throw Error('Use an empty test origin')
  const { id } = await storage.import(file, {
    filename: 'demo.gguf',
    bytes: file.size,
    sha256,
  })
  const inventory = []
  for await (const artifact of storage.list()) inventory.push(artifact.id)
  const metadata = await storage.stat(id)
  if (metadata?.state !== 'available' || !inventory.includes(id))
    throw Error('Metadata unavailable')
  const handle = await storage.open(id, { verify: false })
  let streamed = 0
  try {
    const header = await handle.read(0, 4)
    if (new TextDecoder().decode(header) !== 'GGUF')
      throw Error('Missing header')
    await handle.stream().pipeTo(
      new WritableStream({
        write(chunk) {
          streamed += chunk.length
        },
      }),
    )
  } finally {
    await handle.close()
  }
  if (streamed !== metadata.bytes) throw Error('Truncated stream')

  // Only here is a runtime needed. loadLocal takes a fresh, verified lease.
  const { loadLocal } = await import('@hydra-mesh/distributed-llm/local')
  const session = await loadLocal({
    model: { storage, ids: [id] },
    backend: 'cpu',
  })
  let generated
  try {
    if ((await storage.stat(id)).activeLeases !== 1)
      throw Error('Missing inference lease')
    for await (const text of session.generate({
      prompt: 'Count from one.',
      maxTokens: 8,
    })) {
      if (typeof text !== 'string') throw Error('Expected text')
    }
    generated = session.metrics.generatedTokens
  } finally {
    await session.dispose()
  }

  await storage.remove(id)
  if (await storage.stat(id)) throw Error('Removal failed')
  return { streamed, generated }
}
