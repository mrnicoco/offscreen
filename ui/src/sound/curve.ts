// Changes the points of an automation curve. Every function returns a new list and leaves the old one alone.
import type { Point, Shape } from './evaluate.ts'

const round = (x: number, digits: number) => Number(x.toPrecision(digits))
export const point = (time: number, offset: number, shape?: Shape): Point => {
  const t = Math.max(0, Math.round(time * 10000) / 10000), o = round(offset, 6)
  return shape && shape !== 'line' ? [t, o, shape] : [t, o]
}

export function add(curve: Point[], time: number, offset: number): { curve: Point[]; index: number } {
  const p = point(time, offset), after = curve.findIndex(q => q[0] > p[0]), index = after < 0 ? curve.length : after
  const before = curve[index - 1]
  if (before?.[2] && index < curve.length) p[2] = before[2]  // the new point splits a segment, which keeps its shape
  return { curve: [...curve.slice(0, index), p, ...curve.slice(index)], index }
}
export const remove = (curve: Point[], index: number) => curve.filter((_, i) => i !== index)

// A point can't pass its neighbours, because time only moves forward.
export function move(curve: Point[], index: number, time: number, offset: number): Point[] {
  const low = curve[index - 1]?.[0] ?? 0, high = curve[index + 1]?.[0] ?? Infinity
  return curve.map((p, i) => (i === index ? point(Math.min(high, Math.max(low, time)), offset, p[2]) : p))
}
export const reshape = (curve: Point[], index: number, shape: Shape) => curve.map((p, i) => (i === index ? point(p[0], p[1], shape) : p))

// Replaces what the curve does between two moments by a line that was drawn, and joins it to what is around.
export function draw(curve: Point[], drawn: Point[], tolerance: number): Point[] {
  if (!drawn.length) return curve
  const line = simplify([...drawn].sort((a, b) => a[0] - b[0]), tolerance).map(p => point(p[0], p[1]))
  const from = line[0][0], to = line.at(-1)![0]
  return [...curve.filter(p => p[0] < from), ...line, ...curve.filter(p => p[0] > to)]
}

// Keeps the points that matter, so a line drawn by hand stays easy to edit. The offset error stays under the tolerance.
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points
  const keep = new Set([0, points.length - 1]), todo: [number, number][] = [[0, points.length - 1]]
  while (todo.length) {
    const [a, b] = todo.pop()!, [ta, va] = points[a], [tb, vb] = points[b]
    let worst = tolerance, at = -1
    for (let i = a + 1; i < b; ++i) {
      const expected = tb === ta ? va : va + (vb - va) * (points[i][0] - ta) / (tb - ta), error = Math.abs(points[i][1] - expected)
      if (error > worst) worst = error, at = i
    }
    if (at >= 0) keep.add(at), todo.push([a, at], [at, b])
  }
  return points.filter((_, i) => keep.has(i))
}

// Ready-made shapes between two moments. `low` and `high` are offsets.
export const shapes: { name: string; make: (from: number, to: number, low: number, high: number) => Point[] }[] = [
  { name: 'Rise', make: (a, b, low, high) => [point(a, low, 'smooth'), point(b, high)] },
  { name: 'Fall', make: (a, b, low, high) => [point(a, high, 'smooth'), point(b, low)] },
  { name: 'Swell', make: (a, b, low, high) => [point(a, low, 'smooth'), point((a + b) / 2, high, 'smooth'), point(b, low)] },
  { name: 'Dip', make: (a, b, low, high) => [point(a, high, 'smooth'), point((a + b) / 2, low, 'smooth'), point(b, high)] },
  { name: 'Hit', make: (a, b, low, high) => [point(a, low), point(a + (b - a) * 0.04, high, 'smooth'), point(b, low)] },
  { name: 'Steps', make: (a, b, low, high) => Array.from({ length: 8 }, (_, i) => point(a + (b - a) * i / 8, i % 2 ? low : high, 'hold')).concat([point(b, low)]) },
]
