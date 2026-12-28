// The clicks that count the beats while somebody records, and how late sound leaves this computer.
let audio: AudioContext | undefined
const context = () => (audio ??= new AudioContext({ latencyHint: 'interactive' }))

/** Seconds between playing a sound and hearing it. A hit is that much earlier than the clock says. */
export const lag = () => context().outputLatency || context().baseLatency || 0

/**
 * Clicks on every beat until the returned function is called. `next` says how many seconds are left to the next beat
 * and whether it opens a bar, or nothing while no sound plays.
 */
export function count(next: () => { wait: number; strong: boolean } | undefined): () => void {
  const c = context()
  void c.resume()
  let last = -1
  const timer = setInterval(() => {
    const beat = next()
    if (!beat || beat.wait > 0.12) return
    const at = c.currentTime + Math.max(0, beat.wait)
    if (at - last < 0.09) return  // this one is already on its way
    last = at
    const tone = new OscillatorNode(c, { frequency: beat.strong ? 1760 : 1175 }), level = new GainNode(c, { gain: 0 })
    level.gain.setValueAtTime(beat.strong ? 0.22 : 0.12, at)
    level.gain.exponentialRampToValueAtTime(0.0005, at + 0.05)
    tone.connect(level).connect(c.destination)
    tone.start(at); tone.stop(at + 0.06)
  }, 25)
  return () => clearInterval(timer)
}
