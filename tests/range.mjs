import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const [model]=JSON.parse(readFileSync(new URL('../src/models.json',import.meta.url)))
const res=await fetch(model.url,{headers:{Range:'bytes=0-63',Origin:'https://hydra-mesh.github.io'}})
const range=res.headers.get('Content-Range')
const origin=res.headers.get('Access-Control-Allow-Origin')
assert.equal(res.status,206)
assert.equal(range,'bytes 0-63/'+model.bytes)
assert.equal((await res.text()).slice(0,4),'GGUF')
console.log(JSON.stringify({status:'PASS',sha:model.sha,method:'GET',range,http:res.status,origin}))
