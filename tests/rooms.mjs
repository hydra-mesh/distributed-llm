import { preview } from 'vite'
import { spawn } from 'node:child_process'
const server = await preview({ preview: { host: '127.0.0.1' } })
try {
  const child = spawn(
    process.execPath,
    ['stage/test.mjs', server.resolvedUrls.local[0] + 'stage/'],
    { stdio: 'inherit' },
  )
  process.exitCode = await new Promise((resolve) =>
    child.once('exit', (code) => resolve(code ?? 1)),
  )
} finally {
  await server.close()
}
