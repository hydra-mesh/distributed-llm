import { existsSync } from 'node:fs'
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}
export default {
 base:'./',server:{headers,fs:{allow:[process.cwd(),'/workspace/models']}},preview:{headers},
 build:{assetsInlineLimit:0,rollupOptions:{input:['index.html','stage/index.html','rpc/index.html'].filter(f=>existsSync(f))}}
}
