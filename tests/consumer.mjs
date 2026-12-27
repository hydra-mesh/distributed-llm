import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { preview } from 'vite'
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'
const dir = await mkdtemp(join(tmpdir(), 'hydra-consumer-'))
const npm = (args, cwd = dir) =>
  execFileSync('npm', args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
try {
  await cp('examples/vite', dir, {
    recursive: true,
    filter: (f) => !f.includes('node_modules') && !f.includes('/dist'),
  })
  let source = process.argv[2]
  if (!source) {
    npm(['pack', '--silent', '--pack-destination', dir], process.cwd())
    source = './hydra-mesh-distributed-llm-0.2.0.tgz'
  } else if (!/^github:hydra-mesh\/distributed-llm#[a-f0-9]{40}$/.test(source))
    throw Error('Use a pinned revision')
  npm(['install', '--no-audit', '--no-fund', source])
  await writeFile(
    join(dir, 'check.mjs'),
    `
 import {assessProfiles,adviseProfiles,estimateProfile,hybridOptions} from '@hydra-mesh/distributed-llm/advisor'
 import models from '@hydra-mesh/distributed-llm/models.json' with {type:'json'}
 if(!adviseProfiles||!estimateProfile||!models.some(m=>m.id==='Qwen3.6-35B-A3B-UD-Q4_K_M'))throw Error('Missing profile exports')
 const q4=models.find(m=>m.id==='Qwen3.6-35B-A3B-UD-Q4_K_M')
 if(!assessProfiles||hybridOptions(q4,131072,20,[11e9,15e9])[0]?.banks!==4)throw Error('Missing host planning exports')
 import {planQwen36Session,qwen36Memory,planSession,deviceAssignment} from '@hydra-mesh/distributed-llm/advisor'
 import {prepareDevice,deviceSource,openQwen36Stage,qwen36Tokenizer} from '@hydra-mesh/distributed-llm/runtime'
 import manifest from '@hydra-mesh/distributed-llm/parts-q4.json' with {type:'json'}
 if(!planQwen36Session||qwen36Memory(131072,0,40,0).kvBytes!==5*2**30)throw Error('Missing disk planning exports')
 if(!openQwen36Stage||!qwen36Tokenizer||!planSession||!deviceAssignment||!prepareDevice||!deviceSource||manifest.sha256!==q4.files[0].sha256)throw Error('Missing session exports')
 import {estimateStage} from '@hydra-mesh/distributed-llm/distributed'
 import {plan} from '@hydra-mesh/distributed-llm/placement'
 import {createModelStorage} from '@hydra-mesh/distributed-llm/storage'
 import {loadLocal} from '@hydra-mesh/distributed-llm'
 if(estimateStage({start:0,end:24},128,true).weightBytes!==485452288||!plan||!loadLocal||!createModelStorage)throw Error('Invalid exports')
 `,
  )
  execFileSync(process.execPath, ['check.mjs'], { cwd: dir })
  for (const mode of ['nodenext', 'bundler'])
    npm([
      'exec',
      '--',
      'tsc',
      '--strict',
      '--target',
      'ES2023',
      '--module',
      mode === 'bundler' ? 'esnext' : 'nodenext',
      '--moduleResolution',
      mode,
      '--noEmit',
      'main.ts',
    ])
  npm(['run', 'build', '--', '--base', '/demo/'])
  const installed = join(dir, 'node_modules/@hydra-mesh/distributed-llm/lib')
  await cp(join(installed, 'browser'), join(dir, 'dist/browser'), {
    recursive: true,
  })
  await cp(join(installed, 'browser.html'), join(dir, 'dist/browser.html'))
  const server = await preview({
    root: dir,
    configFile: false,
    base: '/demo/',
    preview: { host: '127.0.0.1' },
  })
  try {
    for (const engine of [chromium, firefox, webkit]) {
      const b = await engine.launch()
      try {
        for (const entry of ['', 'browser.html']) {
          const page = await b.newPage()
          const assets = []
          page.on('response', (r) => {
            if (r.url().includes('.wasm')) assets.push(r.status())
          })
          await page.goto(server.resolvedUrls.local[0] + entry)
          if (entry)
            await page.waitForFunction(
              () =>
                typeof document.querySelector('button').onclick === 'function',
            )
          else
            await page.waitForSelector('pre[data-storage]', {
              state: 'attached',
            })
          assert.deepEqual(assets, [])
          if (process.env.MODEL) {
            await page.setInputFiles('input', resolve(process.env.MODEL))
            await page.click('button')
            await page.waitForFunction(
              () => !document.querySelector('button').disabled,
              undefined,
              { timeout: 120000 },
            )
            const out = await page.textContent('pre')
            assert.equal(
              await page.getAttribute('pre', 'data-done'),
              'true',
              out,
            )
            assert.ok(out.length)
            assert.ok(assets.includes(200))
          }
          console.log(
            entry || 'vite',
            engine.name(),
            b.version(),
            process.env.MODEL ? 'generated' : 'storage probe',
            assets,
          )
          await page.close()
        }
      } finally {
        await b.close()
      }
    }
  } finally {
    await server.close()
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
