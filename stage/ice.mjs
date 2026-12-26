import { firefox, chromium, webkit } from 'playwright'
for (const [name, engine] of Object.entries({ firefox, chromium, webkit })) {
  const b = await engine.launch()
  try {
    const p = await b.newPage()
    await p.goto(process.argv[2] ?? 'http://localhost:5184/stage/')
    console.log(
      name,
      await p.evaluate(async () => {
        if (!window.RTCPeerConnection) return 'RTC unavailable'
        const pc = new RTCPeerConnection({ iceServers: [] })
        const kinds = []
        const done = new Promise((resolve) => {
          pc.onicecandidate = ({ candidate: c }) => {
            if (c) kinds.push(c.type)
            else resolve('complete')
          }
          setTimeout(() => resolve('timeout'), 5000)
        })
        pc.createDataChannel('probe')
        await pc.setLocalDescription(await pc.createOffer())
        const result = await done
        pc.close()
        return { kinds, result }
      }),
    )
  } finally {
    await b.close()
  }
}
