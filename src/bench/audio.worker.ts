/**
 * Generate four synthetic 48 kHz channels, mix to mono and meter a 20 ms frame.
 * No microphone or audio output. Main thread observes only aggregate timings.
 */
let previous = performance.now()
let worstGapMs = 0
let frames = 0
const channels = [110, 233, 349, 440].map((frequency) =>
  Float32Array.from({ length: 960 }, (_, i) =>
    Math.sin((i * frequency * 2 * Math.PI) / 48000),
  ),
)
setInterval(() => {
  const now = performance.now()
  worstGapMs = Math.max(worstGapMs, now - previous)
  previous = now
  let power = 0
  for (let i = 0; i < 960; i++) {
    let mono = 0
    for (const channel of channels) mono += channel[i] / channels.length
    power += mono * mono
  }
  self.postMessage({
    frames: ++frames,
    worstGapMs,
    rms: Math.sqrt(power / 960),
  })
}, 20)
export {}
