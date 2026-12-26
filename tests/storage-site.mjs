import { build, preview } from 'vite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Static output avoids HMR races when deleting a worker or tab during a write.
export async function serve(input, run, plugins = []) {
  const outDir = await mkdtemp(join(tmpdir(), 'hydra-storage-'))
  const config = {
    configFile: false,
    publicDir: false,
    build: { outDir, rollupOptions: { input } },
    logLevel: 'error',
    plugins,
  }
  let server
  try {
    await build(config)
    server = await preview({
      ...config,
      preview: { host: '127.0.0.1', port: 5236 },
    })
    await run(server.resolvedUrls.local[0] + input)
  } finally {
    await server?.close()
    await rm(outDir, { recursive: true, force: true })
  }
}
