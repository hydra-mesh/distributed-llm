import { loadLocal } from '@hydra-mesh/distributed-llm'
import { createModelStorage } from '@hydra-mesh/distributed-llm/storage'

const file = document.querySelector('input')!
const button = document.querySelector('button')!
const output = document.querySelector('pre')!
file.onchange = () => {
  button.disabled = !file.files?.length
}
button.onclick = async () => {
  button.disabled = true
  output.textContent = ''
  try {
    const session = await loadLocal({
      model: file.files![0],
      backend: 'cpu',
      threads: 1,
      contextSize: 1024,
    })
    try {
      for await (const text of session.generate({
        prompt: 'Tel van één tot drie.',
        temperature: 0,
        maxTokens: 12,
      }))
        output.textContent += text
      output.dataset.done = 'true'
    } finally {
      await session.dispose()
    }
  } catch (error) {
    output.textContent = String(error)
  } finally {
    button.disabled = false
  }
}
createModelStorage()
  .capabilities()
  .then((c) => {
    output.dataset.storage = String(c.available)
  })
