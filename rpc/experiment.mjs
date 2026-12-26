import {Wllama} from '@wllama/wllama'
import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url'
import {joinRoom} from '@hydra-mesh/peer-network'
import {bridge} from './bridge.mjs'

const engine = new Wllama({default: wasm})
engine.setCompat(null)
let room
const links = []
export async function connect(options) {
  room = await joinRoom({...options, iceServers: [], waitForPeerMs: 12000})
  return room.peerId
}
export function status() {
  if (links.length === 0) return {}
  return structuredClone(links.length === 1 ? links[0].stats : {peers: links.map(l => l.stats)})
}
export async function serve(peer, lease) {
  engine.useMultiThread = true
  engine.nbThreads = 2
  const rpc = await engine.startRpcWorkers(1, engine.getWorkerResources(), [])
  links.push(bridge(room, peer, rpc.channels[0].sab, false, lease))
}
function attach(peers, leases) {
  const original = engine.startRpcWorkers.bind(engine)
  engine.startRpcWorkers = async (count, resources, started) => {
    const local = count > peers.length ? await original(1, resources, started) : null
    const remotes = peers.map((peer, i) => {
      const sab = new SharedArrayBuffer(64 + 2 ** 25)
      links.push(bridge(room, peer, sab, true, leases[i]))
      return {port: 5002 + i, sab, role: 'client'}
    })
    const channels = [...remotes, ...(local?.channels ?? [])]
    return {env: {WLLAMA_RPC_SERVERS: channels.map(c => '127.0.0.1:' + c.port).join(',')}, channels}
  }
}
export async function run(mode, peers, leases, repetitions, file) {
  if (peers.length) attach(peers, leases)
  const blob = file ?? await (await fetch('/model')).blob()
  const config = {n_ctx: 512, n_threads: 2, n_gpu_layers: 0, rpc_workers: mode === 'alone' ? 0 : mode === 'split' ? 2 : mode === 'trio' ? 3 : 1, seed: 42}
  const start = performance.now()
  await engine.loadModel([blob], config)
  const loadMs = performance.now() - start
  const loaded = status(), outputs = []
  function snapshot() {
    const traffic = links.map(({stats: {commands, ...rest}}) => rest)
    if (traffic.length > 1) return {peers: traffic}
    return traffic[0] ?? {}
  }
  const prompt = '<|im_start|>user\nCount from 1 to 10 in English.<|im_end|>\n<|im_start|>assistant\n'
  for (let i = 0; i < repetitions; i++) {
    const t0 = performance.now()
    const samples = []
    await engine.createCompletion({prompt, temperature: 0, max_tokens: 16, stream: true,
      onData: chunk => samples.push({ms: performance.now() - t0, piece: chunk.choices[0].text, ...snapshot(), timings: chunk.timings})})
    outputs.push(samples)
  }
  return {final: status(), config, loadMs, loaded, prompt, outputs, runtime: Wllama.getLibllamaVersion()}
}
export async function close() {
  for (const link of links) link.stop()
  await engine.exit()
  await room?.leave()
}
