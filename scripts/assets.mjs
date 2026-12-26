import { copyFile } from 'node:fs/promises'
await copyFile('src/distributed/kernel.wasm', 'lib/distributed/kernel.wasm')
// TypeScript rewrites emitted JS imports, but retains source extensions in .d.ts.
import { glob, readFile, writeFile } from 'node:fs/promises'
for await (const file of glob('lib/**/*.d.ts')) {
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.replace(/\.ts(['"])/g, '.js$1'))
}
