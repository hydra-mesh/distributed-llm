// Independent llama.cpp mmap reference. Only fixed public synthetic input.
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { requests, direct } from '../dutch/cases.mjs'
import weights from './weights.json' with { type: 'json' }
import { verify } from './verify.mjs'

const root = resolve(process.env.NATIVE ?? '../native', 'package.json')
const require = createRequire(root)
const binding = pathToFileURL(require.resolve('node-llama-cpp'))
const { getLlama } = await import(binding)
const version = JSON.parse(
  readFileSync(new URL('../package.json', binding)),
).version
if (version !== '3.22.5') throw Error('Use node-llama-cpp 3.22.5')
const capacity = Number(process.env.CTX ?? 512)
if (![512, 131072].includes(capacity)) throw Error('Use 512 or 131072')
const file = await verify()
const llama = await getLlama({ gpu: false, build: 'never' })
const model = await llama.loadModel({
  modelPath: file,
  useMmap: true,
  useMlock: false,
  lazyMode: true,
  gpuLayers: 0,
  // This disk experiment relies on demand paging under an external RAM cap.
  ignoreMemorySafetyChecks: true,
})
if (!model.useMmap) throw Error('Disk-backed mapping required')
const suite =
  process.env.SUITE === 'direct'
    ? direct()
    : process.env.SUITE === '1'
      ? requests()
      : [
          {
            id: 'mini',
            task: 'completion',
            prompt: '1, 2, 3, 4,',
            maxTokens: 6,
          },
          {
            id: 'correction',
            task: 'note',
            prompt:
              'Noor krijgt de sleutel. Correctie: Daan krijgt hem. Wie krijgt de sleutel? Antwoord met één naam.',
            maxTokens: 12,
          },
        ]
try {
  for (const { id, task, prompt, maxTokens } of suite) {
    const ctx = await model.createContext({
      contextSize: capacity,
      ignoreMemorySafetyChecks: true,
      threads: 3,
      batchSize: 64,
    })
    try {
      if (ctx.contextSize !== capacity) throw Error('Context size changed')
      const seq = ctx.getSequence()
      const text =
        task === 'completion'
          ? prompt
          : '<|im_start|>user\n' +
            prompt +
            '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
      const input = model.tokenize(text, true)
      const output = []
      const start = performance.now()
      for await (const token of seq.evaluate(input, {
        temperature: 0,
        repeatPenalty: false,
      })) {
        output.push(token)
        if (output.length >= maxTokens) break
      }
      if (!output.length) throw Error('Empty generation')
      console.log(
        JSON.stringify({
          version,
          sha256: weights.sha256,
          mmap: model.useMmap,
          contextSize: ctx.contextSize,
          maxRssKiB: process.resourceUsage().maxRSS,
          majorFaults: process.resourceUsage().majorPageFault,
          id,
          task,
          input,
          output,
          synthetic: model.detokenize(output),
          elapsedMs: performance.now() - start,
        }),
      )
    } finally {
      await ctx.dispose()
    }
  }
} finally {
  await model.dispose()
  await llama.dispose()
}
