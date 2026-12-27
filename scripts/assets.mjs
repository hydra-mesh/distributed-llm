import { mkdir } from 'node:fs/promises'
import { copyFile } from 'node:fs/promises'
await copyFile('src/distributed/kernel.wasm', 'lib/distributed/kernel.wasm')
await copyFile('src/runtime/qwen36.wasm', 'lib/runtime/qwen36.wasm')
// TypeScript rewrites emitted JS imports, but retains source extensions in .d.ts.
import { glob, readFile, writeFile } from 'node:fs/promises'
await mkdir('lib/runtime/qwen', { recursive: true })
for await (const file of glob('src/runtime/qwen/*.mjs'))
  await copyFile(file, file.replace(/^src/, 'lib'))
for await (const file of glob('lib/**/*.d.ts')) {
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.replace(/\.ts(['"])/g, '.js$1'))
}

// A second entry for plain <script type="module"> consumers. Keep workers and WASM
// external, relative to this module, including under a nested deployment prefix.
const { build } = await import('vite')
await build({
  configFile: false,
  publicDir: false,
  base: './',
  logLevel: 'error',
  build: {
    outDir: 'lib/browser',
    assetsInlineLimit: 0,
    target: 'es2023',
    rollupOptions: {
      input: 'src/index.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'index.js' },
    },
  },
})
await copyFile('examples/browser.html', 'lib/browser.html')
