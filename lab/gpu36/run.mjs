import { chromium } from 'playwright'
import { open, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import layout from '../../src/runtime/qwen/layout.mjs'
import { tensors } from '../../src/runtime/qwen/tensors.mjs'
import { decoder, experts } from '../../src/runtime/qwen/decoder.mjs'
import manifest from '../moe/parts-q4.json' with { type: 'json' }

const args =
  process.env.HARDWARE === '1'
    ? []
    : [
        '--enable-unsafe-webgpu',
        '--use-angle=swiftshader',
        '--enable-features=Vulkan',
      ]
const code = await readFile(new URL('./expert.wgsl', import.meta.url), 'utf8')
const kernel = await WebAssembly.compile(
  await readFile(new URL('../../src/distributed/kernel.wasm', import.meta.url)),
)
const filename = process.env.MODEL ?? '../models/moe.gguf'

// Feed the runtime decoder one deterministic, synthetic hidden state.
// Capture its actual router decisions and input after the attention sublayer.
async function fixture(file, layer) {
  const { length, offset } = manifest.parts[layer + 1]
  const part = Buffer.allocUnsafe(length)
  let pos = 0
  while (pos < length) {
    const { bytesRead } = await file.read(part, pos, length - pos, offset + pos)
    assert.ok(bytesRead)
    pos += bytesRead
  }
  const digest = createHash('sha256').update(part).digest('hex')
  assert.equal(digest, manifest.sha256ByPart[layer + 1])
  function read(start, n) {
    assert.ok(start >= offset && start + n <= offset + length)
    return part.subarray(start - offset, start - offset + n)
  }
  const t = tensors(
    layout,
    read,
    (await WebAssembly.instantiate(kernel)).exports,
    0,
  )
  let data
  const model = decoder(t, layer, layer + 1, (l, x, ids) => {
    assert.equal(l, layer)
    assert.equal(new Set(ids).size, 8)
    const down = layout['blk.' + l + '.ffn_down_exps'].kind
    assert.ok(down === 13 || down === 14)
    const matrices = ['gate', 'up', 'down'].flatMap((key) => {
      const v = layout['blk.' + l + '.ffn_' + key + '_exps']
      assert.equal(v.kind, key === 'down' ? down : 12)
      assert.deepEqual(
        v.dims,
        key === 'down' ? [512, 2048, 256] : [2048, 512, 256],
      )
      const stride = v.bytes / 256
      return ids.map((id) => read(v.offset + stride * id, stride))
    })
    const values = experts(t, l, x, ids)
    const expected = new Float32Array(8 * 2048)
    values.forEach((v, i) => expected.set(v, i * 2048))
    data = {
      layer,
      digest,
      down,
      ids,
      input: Buffer.from(x.buffer, x.byteOffset, x.byteLength),
      weights: Buffer.concat(matrices),
      expected: Buffer.from(expected.buffer),
    }
    return values
  })
  await model.apply(
    Float32Array.from({ length: 2048 }, (_, i) => Math.sin(i * 0.17 + layer)),
    0,
  )
  return data
}

async function compute({ code, down, fallback }) {
  const adapter = await navigator.gpu?.requestAdapter({
    forceFallbackAdapter: fallback,
  })
  if (!adapter) throw Error('Missing requested WebGPU adapter')
  const { architecture, isFallbackAdapter } = adapter.info
  if (isFallbackAdapter !== fallback)
    throw Error('Unexpected adapter ' + architecture)
  const device = await adapter.requestDevice()
  const buffers = []
  try {
    device.pushErrorScope('validation')
    const shader = device.createShaderModule({ code })
    const info = await shader.getCompilationInfo()
    const errors = info.messages.filter((m) => m.type === 'error')
    if (errors.length)
      throw Error(errors.map((m) => m.lineNum + ' ' + m.message).join('\n'))
    const buf = (size, usage) => {
      const b = device.createBuffer({ size, usage })
      buffers.push(b)
      return b
    }
    const u = GPUBufferUsage
    const [weights, input, reference] = await Promise.all(
      ['weights', 'input', 'expected'].map(async (name) =>
        (await fetch('/' + name)).arrayBuffer(),
      ),
    )
    const expected = new Float32Array(reference)
    const w = buf(weights.byteLength, u.STORAGE | u.COPY_DST)
    const x = buf(input.byteLength, u.STORAGE | u.COPY_DST)
    const scratch = buf(8192 * 4, u.STORAGE)
    const y = buf(reference.byteLength, u.STORAGE | u.COPY_SRC)
    const readback = buf(reference.byteLength, u.COPY_DST | u.MAP_READ)
    const stages = await Promise.all(
      [12, down].map(async (kind) => {
        const pipeline = await device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module: shader, entryPoint: 'main', constants: { kind } },
        })
        const group = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [w, x, scratch, y].map((buffer, binding) => ({
            binding,
            resource: { buffer },
          })),
        })
        return { pipeline, group, rows: kind === 12 ? 8192 : 16384 }
      }),
    )
    const times = []
    let maxAbs = 0,
      sumSquared = 0,
      norm = 0
    for (let trial = 0; trial < 4; trial++) {
      const start = performance.now()
      if (!trial) device.queue.writeBuffer(w, 0, weights)
      device.queue.writeBuffer(x, 0, input)
      const enc = device.createCommandEncoder()
      for (const { pipeline, group, rows } of stages) {
        const pass = enc.beginComputePass()
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(rows)
        pass.end()
      }
      enc.copyBufferToBuffer(y, 0, readback, 0, reference.byteLength)
      device.queue.submit([enc.finish()])
      await readback.mapAsync(GPUMapMode.READ)
      const values = new Float32Array(readback.getMappedRange()).slice()
      readback.unmap()
      times.push(performance.now() - start)
      for (let i = 0; i < values.length; i++) {
        const delta = values[i] - expected[i]
        if (!Number.isFinite(delta)) throw Error('Nonfinite result')
        maxAbs = Math.max(maxAbs, Math.abs(delta))
        sumSquared += delta ** 2
        norm += expected[i] ** 2
      }
    }
    const failure = await device.popErrorScope()
    if (failure) throw Error(failure.message)
    return {
      architecture,
      isFallbackAdapter,
      outputSize: expected.length,
      weightBytes: weights.byteLength,
      firstMs: times[0],
      residentMs: times.slice(1),
      maxAbs,
      relativeL2: Math.sqrt(sumSquared / norm),
    }
  } finally {
    buffers.forEach((b) => b.destroy())
    device.destroy()
  }
}
const browser = await chromium.launch({ args })
try {
  await using file = await open(filename, 'r')
  for (const layer of [0, 39]) {
    const page = await browser.newPage()
    const data = await fixture(file, layer)
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'https://gpu.test') return route.abort()
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>GPU fixture</title>',
        })
      const key = url.pathname.slice(1)
      if (!['weights', 'input', 'expected'].includes(key)) return route.abort()
      return route.fulfill({
        contentType: 'application/octet-stream',
        body: data[key],
      })
    })
    await page.goto('https://gpu.test/')
    const result = await page.evaluate(compute, {
      code,
      down: data.down,
      fallback: args.length > 0,
    })
    assert.equal(result.outputSize, 16384)
    assert.ok(result.relativeL2 < 1e-5, JSON.stringify(result))
    assert.ok(result.maxAbs < 1e-4, JSON.stringify(result))
    console.log(
      JSON.stringify({
        version: browser.version(),
        layer,
        shaderSha256: createHash('sha256').update(code).digest('hex'),
        partSha256: data.digest,
        experts: data.ids,
        down: data.down,
        ...result,
        status: 'PASS',
      }),
    )
    await page.close()
  }
} finally {
  await browser.close()
}
