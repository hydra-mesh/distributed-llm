import { existsSync } from 'node:fs'
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}
export default {
  base: './',
  server: { headers },
  preview: { headers },
  build: {
    assetsInlineLimit: 0,
    rollupOptions: {
      input: ['index.html', 'stage/index.html'].filter((f) => existsSync(f)),
    },
  },
}
