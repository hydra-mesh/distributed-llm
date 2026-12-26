import { chromium } from 'playwright'
import { preview } from 'vite'
const server = await preview({ preview: { host: '127.0.0.1' } })
try {
  for (const args of [
    [],
    [
      '--enable-unsafe-webgpu',
      '--use-angle=swiftshader',
      '--enable-features=Vulkan',
    ],
  ]) {
    const b = await chromium.launch({ args })
    try {
      const p = await b.newPage()
      await p.goto(server.resolvedUrls.local[0])
      const probe = await p.evaluate(async () => {
        const adapter = await navigator.gpu?.requestAdapter()
        if (!adapter) return { status: 'BLOCKED', reason: 'No WebGPU adapter' }
        const { architecture, isFallbackAdapter } = adapter.info
        const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits
        const info = {
          architecture,
          isFallbackAdapter,
          maxBufferSize,
          maxStorageBufferBindingSize,
          f16: adapter.features.has('shader-f16'),
        }
        const device = await adapter.requestDevice()
        try {
          const n = 1024
          const buf = device.createBuffer({
            size: 4 * n,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
          })
          const read = device.createBuffer({
            size: 4 * n,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          })
          const module = device.createShaderModule({
            code: '@group(0) @binding(0) var<storage,read_write> v:array<u32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){v[id.x]=id.x*3u;}',
          })
          const pipeline = await device.createComputePipelineAsync({
            layout: 'auto',
            compute: { module, entryPoint: 'main' },
          })
          const group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: buf } }],
          })
          const encoder = device.createCommandEncoder()
          const pass = encoder.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, group)
          pass.dispatchWorkgroups(n / 64)
          pass.end()
          encoder.copyBufferToBuffer(buf, 0, read, 0, 4 * n)
          device.queue.submit([encoder.finish()])
          await read.mapAsync(GPUMapMode.READ)
          const correct = new Uint32Array(read.getMappedRange()).every(
            (v, i) => v === 3 * i,
          )
          read.unmap()
          return {
            ...info,
            status: correct ? 'PASS' : 'FAIL',
            kernel: '1024 uint32 x 3',
          }
        } finally {
          device.destroy()
        }
      })
      console.log(JSON.stringify({ version: b.version(), args, probe }))
    } finally {
      await b.close()
    }
  }
} finally {
  await server.close()
}
