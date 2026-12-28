// Draws one row: the lines of the grid, and in every clip its sound or its notes.
import type { Tempo } from '../core/time.ts'
import { drawPattern } from '../notes/drawPattern.ts'
import { pitchOf } from '../notes/notes.ts'
import type { Placement } from '../core/types.ts'
import type { Part, Row } from './rows.ts'
import type { Snap } from './view.ts'
import type { Wave } from './waves.ts'

const channels = (hex: string) => { const n = parseInt(hex.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255] }
const mixed = new Map<string, string>()
// Some of a colour in white.
export function pale(hex: string, share = 0.27): string {
  const key = hex + share
  if (!mixed.has(key)) mixed.set(key, `rgb(${(/^#[0-9a-f]{6}$/i.test(hex) ? channels(hex) : [84, 100, 124]).map(c => Math.round(255 + (c - 255) * share)).join()})`)
  return mixed.get(key)!
}

// The lines of the grid that are far enough apart to be seen, as [second, strong].
export function lines(tempo: Tempo, grid: Snap, zoom: number, from: number, to: number): [number, boolean][] {
  const out: [number, boolean][] = []
  if (grid === 'frame' || grid === 'off') {
    const steps = [1 / tempo.fps, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 600].filter(s => grid === 'frame' || s !== 1 / tempo.fps)
    const step = steps.find(s => s * zoom >= 9) ?? 600, strong = steps.find(s => s * zoom >= 60) ?? 600
    for (let i = Math.ceil(from / step - 1e-6); i * step < to; ++i) out.push([i * step, Math.abs(i * step / strong - Math.round(i * step / strong)) < 1e-6])
    return out
  }
  const least = Math.min(grid === 'bar' ? 1 : grid, 1)
  let bar = tempo.bar(Math.max(0, tempo.beats(from)))
  for (let at = tempo.seconds(bar.beat); at < to; at = tempo.seconds(bar.beat)) {
    const beat = 60 / tempo.bpm(at) * zoom
    const every = Math.max(1, 2 ** Math.ceil(Math.log2(10 / (beat * bar.beats)))), into = (bar.bar - 1) % every  // of many bars, only some
    if (!into) out.push([at, true])
    const step = every === 1 ? [least, 0.5, 1].find(s => s >= least && s * beat >= 9) : undefined
    if (step) for (let b = step; b < bar.beats - 1e-6; b += step) out.push([tempo.seconds(bar.beat + b), false])
    bar = tempo.bar(bar.beat + bar.beats * (every - into) + 1e-6)
  }
  return out
}

type Look = { zoom: number; from: number; to: number; height: number; tempo: Tempo; grid: Snap; selected: ReadonlySet<string> }

export function drawRow(canvas: HTMLCanvasElement, row: Row, parts: Part[], inside: Part[], wave: Wave | undefined, look: Look) {
  const { zoom, from, to, height, tempo, grid, selected } = look, sharp = Math.min(2, devicePixelRatio || 1), width = to - from
  canvas.width = Math.round(width * sharp); canvas.height = Math.round(height * sharp)
  const c = canvas.getContext('2d')!
  c.scale(sharp, sharp)
  c.translate(-from, 0)
  for (const [at, strong] of lines(tempo, grid, zoom, from / zoom, to / zoom)) {
    c.fillStyle = strong ? 'rgb(17 18 20 / .13)' : 'rgb(17 18 20 / .055)'
    c.fillRect(Math.round(at * zoom), 0, 1, height)
  }
  // A group shows what is in it, in short.
  if (!parts.length) for (const p of inside) {
    const x = Math.max(from, p.start * zoom), w = Math.min(to, p.end * zoom) - x
    if (w > 0) { c.globalAlpha = p.mute ? 0.25 : 0.55; c.fillStyle = row.colour; c.fillRect(x, height / 2 - 3, Math.max(1, w - 1), 6) }
  }
  c.globalAlpha = 1
  for (const p of parts) {
    const x = p.start * zoom, w = Math.max(3, (p.end - p.start) * zoom - 1), left = Math.max(x, from - 4), right = Math.min(x + w, to + 4)
    if (right <= left) continue
    const top = 3, tall = height - 7, chosen = selected.has(p.at)
    c.save()
    c.beginPath(); c.roundRect(x, top, w, tall, 5); c.clip()
    if (p.absent) {
      c.strokeStyle = '#b4b9c0'; c.setLineDash([4, 4]); c.lineWidth = 1.5
      c.strokeRect(x + 1, top + 1, w - 2, tall - 2); c.restore(); continue
    }
    c.globalAlpha = p.mute ? 0.4 : 1
    c.fillStyle = p.mute ? '#dfe2e6' : pale(row.colour, chosen ? 0.42 : row.kind === 'layer' ? 0.18 : 0.27)
    c.fillRect(left, top, right - left, tall)
    const y0 = top + (row.kind === 'layer' ? 3 : 19), room = height - 4 - y0
    if (p.pattern) {
      const item = p.item as Placement, key = row.layer.key === undefined ? undefined : pitchOf(row.layer.key)
      const pattern = key === undefined ? p.pattern : { ...p.pattern, notes: (p.pattern.notes ?? []).filter(n => pitchOf(n.pitch) === key) }
      drawPattern(c, pattern, { x, y: y0, width: w, height: room }, row.colour, { offset: item.offset ?? 0, beats: item.beats ?? pattern.beats, drums: row.layer.source?.type === 'drums' || key !== undefined })
      // A white line where the pattern begins again.
      c.fillStyle = '#fff'
      const wide = w / (item.beats ?? pattern.beats) * pattern.beats
      if (wide > 6) for (let r = x + wide * (1 - (item.offset ?? 0) / pattern.beats || 1); r < x + w - 2; r += wide) c.fillRect(Math.round(r) - 1, top, 2, tall)
    } else if (wave) {
      const middle = y0 + room / 2, loud = 10 ** (p.gain / 20)
      c.fillStyle = row.colour
      c.beginPath()
      const step = 1, first = Math.floor(left), level = (px: number) => {
        const a = ((px / zoom) - p.zero) * wave.rate, b = ((px + step) / zoom - p.zero) * wave.rate
        let peak = 0
        for (let i = Math.max(0, Math.floor(a)); i < Math.max(b, Math.floor(a) + 1) && i < wave.peaks.length; ++i) peak = Math.max(peak, wave.peaks[i]!)
        const t = px / zoom, fade = Math.min(1, p.fadeIn ? (t - p.start) / p.fadeIn : 1, p.fadeOut ? (p.end - t) / p.fadeOut : 1)
        return Math.min(1, (peak * loud * Math.max(0, fade)) ** 0.6) * room / 2
      }
      const heights: number[] = []
      for (let px = first; px < right; px += step) heights.push(Math.max(0.5, level(px)))
      c.moveTo(first, middle)
      heights.forEach((h, i) => c.lineTo(first + i * step, middle - h))
      for (let i = heights.length - 1; i >= 0; --i) c.lineTo(first + i * step, middle + heights[i]!)
      c.fill()
    }
    c.globalAlpha = 0.72; c.fillStyle = '#f0f1f3'
    if (p.fadeIn) { c.beginPath(); c.moveTo(x, top); c.lineTo(x + p.fadeIn * zoom, top); c.lineTo(x, top + tall); c.fill() }
    if (p.fadeOut) { const e = x + w; c.beginPath(); c.moveTo(e, top); c.lineTo(e - p.fadeOut * zoom, top); c.lineTo(e, top + tall); c.fill() }
    c.restore()
    if (chosen) { c.strokeStyle = '#111214'; c.lineWidth = 2; c.beginPath(); c.roundRect(x + 1, top + 1, w - 2, tall - 2, 4); c.stroke() }
  }
}
