// One clock for everything that moves: the playhead, meters and moving knobs draw together, once per frame of the screen.
const drawn = new Set<(time: number) => void>()
let running = 0

function step(time: number) {
  for (const draw of drawn) draw(time)
  running = drawn.size ? requestAnimationFrame(step) : 0
}

// Calls `draw` on every frame, until the function that it returns is called.
export function onFrame(draw: (time: number) => void): () => void {
  drawn.add(draw)
  running ||= requestAnimationFrame(step)
  return () => { drawn.delete(draw) }
}
