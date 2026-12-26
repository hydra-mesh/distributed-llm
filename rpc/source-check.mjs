import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'

// Evaluate upstream HELLO gates from local pinned sources. Does not send RPC.
const [base] = process.argv.slice(2)
function readVersion(project, revision) {
  const root = join(base, project, 'llama.cpp')
  assert.equal(execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),revision)
  const header = readFileSync(join(root,'ggml/include/ggml-rpc.h'),'utf8')
  const impl = readFileSync(join(root,'ggml/src/ggml-rpc/ggml-rpc.cpp'),'utf8')
  assert.match(impl,/response\.major != RPC_PROTO_MAJOR_VERSION \|\| response\.minor > RPC_PROTO_MINOR_VERSION/)
  return ['MAJOR','MINOR','PATCH'].map(k => Number(header.match(new RegExp('RPC_PROTO_'+k+'_VERSION +([0-9]+)'))[1]))
}
const wllama = readVersion('wllama','08c00f2becc85024ef5cb4d705e402bf9a65b0a0')
const llmlet = readVersion('llmlet','2c2e927a267329fe50a047de4d8c8db5b4262464')
assert.notEqual(wllama[0],llmlet[0])
const passed = []
globalThis.Deno = {test(name, fn) {
  assert.equal(fn(), undefined)
  passed.push(name)
}}
const pooled = join(base,'pooled')
assert.equal(execFileSync('git',['-C',pooled,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),'328dc6244188adc75d15022154c79cdffa1b339c')
for (const suite of ['plan','wire']) await import(pathToFileURL(join(pooled,'tests/unit/'+suite+'_test.js')))
console.log(JSON.stringify({wllama,llmlet,matchingMajor:false,passed},null,2))
