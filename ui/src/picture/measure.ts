// What a film shows, as numbers that can move a sound: its cuts, how much moves, how bright it is, and where a point goes.
// Pictures are small and grey, one byte for each dot.
export type Sample = { at: number; grey: Uint8Array }  // seconds, and the picture
export type Measured = { at: number; change: number; light: number }  // the mean difference to the picture before, and the mean light, both 0 to 1

export const rate = 12  // values in a second. Faster than the eye follows, and small enough to keep in the project

export function difference(a: Uint8Array, b: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < a.length; ++i) sum += Math.abs(a[i]! - b[i]!)
  return sum / a.length / 255
}
export function light(a: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < a.length; ++i) sum += a[i]!
  return sum / a.length / 255
}
const middle = (list: number[]) => list.toSorted((a, b) => a - b)[list.length >> 1] ?? 0

// A cut changes the whole picture at once, far more than the pictures around it.
export function cutsOf(all: Measured[], least = 0.5): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  for (let i = 1; i < all.length; ++i) {
    const { at, change } = all[i]!, around = middle(all.slice(Math.max(1, i - 6), i + 7).filter((_, k, a) => a.length < 3 || k !== Math.min(6, i - 1)).map(x => x.change))
    if (change > 0.07 && change > 4 * around + 0.02 && at - (out.at(-1)?.to ?? 0) >= least) out.push({ from: all[i - 1]!.at, to: at })
  }
  return out
}

// Evenly spaced values from samples at any moments.
export function evenly(points: { at: number; value: number }[], seconds: number, step = 1 / rate): number[] {
  const out: number[] = []
  for (let i = 0, k = 0; i * step <= seconds; ++i) {
    const t = i * step
    while (k + 1 < points.length && points[k + 1]!.at <= t) ++k
    const a = points[k], b = points[k + 1]
    out.push(!a ? 0 : !b || t <= a.at ? a.value : a.value + (b.value - a.value) * (t - a.at) / (b.at - a.at))
  }
  return out
}
const short = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000

// Movement and light over the film. The strongest movement is 1, so that quiet films move sounds too. Cuts are no movement.
export function signalsOf(all: Measured[], cuts: { from: number; to: number }[], seconds: number): { motion: number[]; brightness: number[] } {
  const isCut = new Set(cuts.map(c => c.to)), speeds = all.map((m, i) => ({ at: m.at, value: i && !isCut.has(m.at) ? m.change / Math.max(1 / 60, m.at - all[i - 1]!.at) : NaN }))
  speeds.forEach((s, i) => { if (Number.isNaN(s.value)) s.value = speeds[i + 1]?.value || speeds[i - 1]?.value || 0 })
  const smooth = speeds.map((s, i) => { const near = speeds.slice(Math.max(0, i - 2), i + 3); return { at: s.at, value: near.reduce((a, b) => a + b.value, 0) / near.length } })
  const strong = smooth.map(s => s.value).sort((a, b) => a - b)[Math.floor(smooth.length * 0.98)] || 1
  return { motion: evenly(smooth, seconds).map(v => short(v / strong)), brightness: evenly(all.map(m => ({ at: m.at, value: m.light })), seconds).map(short) }
}

// ----- Following a point -----

export type Patch = { grey: Float32Array; size: number }
const at = (grey: Uint8Array, wide: number, high: number, x: number, y: number) => grey[Math.min(high - 1, Math.max(0, y)) * wide + Math.min(wide - 1, Math.max(0, x))]!
export function patchAt(grey: Uint8Array, wide: number, high: number, x: number, y: number, size = 10): Patch {
  const out = new Float32Array((2 * size + 1) ** 2)
  let i = 0
  for (let dy = -size; dy <= size; ++dy) for (let dx = -size; dx <= size; ++dx) out[i++] = at(grey, wide, high, Math.round(x) + dx, Math.round(y) + dy)
  return { grey: out, size }
}
// Looks for the patch around a place. The answer has the new place, and how badly it fits, from 0 to 1.
export function find(grey: Uint8Array, wide: number, high: number, patch: Patch, x: number, y: number, reach: number): { x: number; y: number; off: number } {
  const { size } = patch, side = 2 * size + 1
  // The middle counts most: around the thing there is often the background, which stays behind.
  const weight = (dx: number, dy: number) => Math.max(0.05, 1 - Math.hypot(dx, dy) / size)
  const rate = (cx: number, cy: number, step: number) => {
    let sum = 0, n = 0, here = 0, there = 0
    for (let dy = -size; dy <= size; dy += step) for (let dx = -size; dx <= size; dx += step) {
      const w = weight(dx, dy)
      here += w * at(grey, wide, high, cx + dx, cy + dy); there += w * patch.grey[(dy + size) * side + dx + size]!; n += w
    }
    const lighter = (here - there) / n  // a change of the light alone is no difference
    for (let dy = -size; dy <= size; dy += step) for (let dx = -size; dx <= size; dx += step) sum += weight(dx, dy) * Math.abs(at(grey, wide, high, cx + dx, cy + dy) - lighter - patch.grey[(dy + size) * side + dx + size]!)
    return sum / n / 255
  }
  let best = { x: Math.round(x), y: Math.round(y), off: Infinity }
  const x0 = best.x, y0 = best.y
  const look = (cx: number, cy: number, step: number, score: number) => {
    if (cx < 0 || cy < 0 || cx >= wide || cy >= high) return
    const off = rate(cx, cy, step) + score * 0.0004 * Math.hypot(cx - x0, cy - y0)  // of two that fit as well, the nearer one
    if (off < best.off) best = { x: cx, y: cy, off }
  }
  for (let dy = -reach; dy <= reach; ++dy) for (let dx = -reach; dx <= reach; ++dx) look(x0 + dx, y0 + dy, 2, 1)
  const { x: bx, y: by } = best
  best.off = Infinity
  for (let dy = -1; dy <= 1; ++dy) for (let dx = -1; dx <= 1; ++dx) look(bx + dx, by + dy, 1, 1)
  return best
}
