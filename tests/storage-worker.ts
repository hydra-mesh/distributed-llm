import { createModelStorage } from '../src/storage/index.ts'

self.onmessage = async ({ data }) => {
  const handle = await createModelStorage().open(data)
  try {
    self.postMessage(await handle.read(0, 4))
  } finally {
    await handle.close()
  }
}
