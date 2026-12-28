// The small picture of a pattern, in the library and inside the clips of the timeline.
import type { Pattern } from '../core/types.ts'
import { beatOf, beatsOf, pitchOf, velocityOf } from './notes.ts'

export type Box = { x: number; y: number; width: number; height: number }
export type Shown = { offset?: number; beats?: number; drums?: boolean }
export type Bar = Box & { strength: number }

/** One bar for each note that is heard, repeats and cuts included. Drums get a row for each key and a fixed width. */
export function barsOf(pattern: Pattern, box: Box, { offset = 0, beats = pattern.beats, drums = false }: Shown = {}): Bar[] {
  const notes = (pattern.notes ?? []).filter(n => beatOf(n) < pattern.beats).map(n => ({ beat: beatOf(n), beats: beatsOf(n), pitch: pitchOf(n.pitch), strength: velocityOf(n) }))
  if (!notes.length || beats <= 0 || box.width <= 0) return []
  const keys = [...new Set(notes.map(n => n.pitch))].sort((a, b) => b - a)
  let high = keys[0], low = keys[keys.length - 1]
  const spare = Math.max(0, 11 - (high - low)) / 2  // a few close notes don't fill the whole height
  high += spare; low -= spare
  const rows = drums ? keys.length : high - low + 1, row = box.height / rows, wide = box.width / beats
  const thick = Math.max(1, Math.min(row * 0.8, drums ? 5 : 4)), out: Bar[] = []
  for (let start = -(offset % pattern.beats); start < beats - 1e-6; start += pattern.beats)
    for (const n of notes) {
      const on = start + n.beat, off = Math.min(on + n.beats, start + pattern.beats, beats)
      if (on >= beats - 1e-6 || off <= 1e-6 || (drums && on < -1e-6)) continue
      const from = Math.max(0, on), index = drums ? keys.indexOf(n.pitch) : high - n.pitch
      const width = drums ? Math.max(1, Math.min(3, wide * 0.2)) : Math.max(1, (off - from) * wide - 0.5)
      out.push({ x: box.x + from * wide, y: box.y + (index + 0.5) * row - thick / 2, width: Math.min(width, box.x + box.width - (box.x + from * wide)), height: thick, strength: n.strength })
    }
  return out
}

export function drawPattern(context: CanvasRenderingContext2D, pattern: Pattern, box: Box, colour: string, shown?: Shown): void {
  const alpha = context.globalAlpha
  context.fillStyle = colour
  for (const b of barsOf(pattern, box, shown)) {
    context.globalAlpha = alpha * (0.45 + 0.55 * b.strength)
    context.fillRect(b.x, b.y, b.width, b.height)
  }
  context.globalAlpha = alpha
}
