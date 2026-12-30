// Puts the window of a plugin together from the parts that the plugin program sends (see plugin-host/PROTOCOL.md), for Claude.
import jpeg from 'jpeg-js'
import * as z from 'zod'
import { Mistake } from './address.ts'

type Area = { id: number; x: number; y: number; wide: number; high: number }
export type Parts = { n: number; whole: boolean; panes: Area[]; parts: (Area & { size: number })[] }
type Sheet = { wide: number; high: number; pixels: Uint8Array; there: Uint8Array; missing: number }

const largest = 5000  // pixels on a side

export class WindowPicture {
  #sheets = new Map<number, Sheet>(); #panes: Area[] = []
  last = -1

  // Whether the parts followed the ones before. If not, the whole window is needed again.
  add(p: Parts, files: Uint8Array): boolean {
    if (!p.whole && p.n !== this.last + 1) { this.last = -1; return false }
    if (p.whole) this.#sheets.clear()
    this.last = p.n; this.#panes = p.panes
    for (const { id, wide, high } of p.panes) {
      if (!(wide > 0 && high > 0 && wide <= largest && high <= largest && wide % 1 === 0 && high % 1 === 0)) throw new Mistake('the window is too large for a picture')
      const old = this.#sheets.get(id)
      if (old?.wide !== wide || old.high !== high) this.#sheets.set(id, { wide, high, pixels: new Uint8Array(wide * high * 4), there: new Uint8Array(wide * high), missing: wide * high })
    }
    for (const id of this.#sheets.keys()) if (!p.panes.some(x => x.id === id)) this.#sheets.delete(id)
    let from = 0
    for (const part of p.parts) {
      const file = files.subarray(from, from += part.size), sheet = this.#sheets.get(part.id)
      if (!sheet) continue
      const { width, height, data } = jpeg.decode(file, { useTArray: true, maxMemoryUsageInMB: 100 })
      for (let y = Math.max(0, -part.y); y < height && part.y + y < sheet.high; ++y) {
        const at = (part.y + y) * sheet.wide + part.x, count = Math.min(width, sheet.wide - part.x)
        sheet.pixels.set(data.subarray(y * width * 4, (y * width + count) * 4), at * 4)
        for (let x = at; x < at + count; ++x) if (!sheet.there[x]) { sheet.there[x] = 1; --sheet.missing }
      }
    }
    return true
  }

  get complete() { return this.last >= 0 && this.#panes.length > 0 && [...this.#sheets.values()].every(s => !s.missing) }

  // The place of the first pixel of `file`, counted from the corner of the window. A menu can reach out of it.
  get corner() { return { x: Math.min(...this.#panes.map(p => p.x)), y: Math.min(...this.#panes.map(p => p.y)) } }

  // The window with its open menus and dialogs, as a JPEG file.
  file(): { wide: number; high: number; data: Uint8Array } {
    const { x: left, y: top } = this.corner
    const wide = Math.max(...this.#panes.map(p => p.x + p.wide)) - left, high = Math.max(...this.#panes.map(p => p.y + p.high)) - top
    if (wide > largest || high > largest) throw new Mistake('the window and its menus are too large for a picture')
    const data = new Uint8Array(wide * high * 4).fill(255)
    for (const p of this.#panes) {
      const s = this.#sheets.get(p.id)!
      for (let y = 0; y < p.high; ++y) data.set(s.pixels.subarray(y * p.wide * 4, (y + 1) * p.wide * 4), ((p.y - top + y) * wide + p.x - left) * 4)
    }
    return { wide, high, data: jpeg.encode({ width: wide, height: high, data }, 85).data }
  }
}

// What Claude does in a window, with places in the pixels of the picture.
const x = z.number().min(0).max(largest), y = x
const hold = z.array(z.enum(['shift', 'control', 'alt'])).max(3).optional().describe('Keys that are held meanwhile')
export const step = z.discriminatedUnion('do', [
  z.object({ do: z.literal('click'), x, y, times: z.number().int().min(1).max(2).default(1).describe('2 for a double click'), button: z.enum(['left', 'right']).default('left'), hold }),
  z.object({ do: z.literal('drag'), x, y, to_x: x, to_y: y, hold }),
  z.object({ do: z.literal('scroll'), x, y, down: z.number().min(-50).max(50).describe('In notches of the wheel. Negative is up') }),
  z.object({ do: z.literal('type'), text: z.string().min(1).max(200) }),
  z.object({ do: z.literal('key'), key: z.string().min(1).max(20).describe('A letter, or a name such as "Enter", "Escape", "Backspace" or "ArrowDown"'), hold }),
  z.object({ do: z.literal('wait'), seconds: z.number().min(0.1).max(10) }),
])
export type Step = z.infer<typeof step>
type Event = { do: 'move' | 'down' | 'wheel'; x: number; y: number; [more: string]: unknown } | { do: 'up'; button: number } | { do: 'key'; key: string; keys: number }

// The events for the plugin program, each with the milliseconds after it. Plugins miss a press that comes with the mouse.
export function handOf(steps: Step[]): { event?: Event; pause: number }[] {
  const held = (h: Extract<Step, { do: 'key' }>['hold'] = []) => (h.includes('shift') ? 1 : 0) + (h.includes('control') ? 2 : 0) + (h.includes('alt') ? 4 : 0)
  return steps.flatMap((s): { event?: Event; pause: number }[] => {
    switch (s.do) {
      case 'wait': {  // in parts, because the program lets go of a window after a long silence
        const parts = Math.ceil(s.seconds / 2)
        // Letting go of nothing makes the program look for a change once more.
        return [...Array.from({ length: parts }, () => ({ pause: s.seconds * 1000 / parts })), { event: { do: 'up', button: 0 }, pause: 0 }]
      }
      case 'type': return Array.from(s.text, key => ({ event: { do: 'key', key, keys: 0 }, pause: 30 }))
      case 'key': return [{ event: { do: 'key', key: s.key, keys: held(s.hold) }, pause: 80 }]
      case 'scroll': return [{ event: { do: 'move', x: s.x, y: s.y, keys: 0 }, pause: 100 }, { event: { do: 'wheel', x: s.x, y: s.y, across: 0, down: s.down, keys: 0 }, pause: 200 }]
      case 'click': {
        const at = { x: s.x, y: s.y, keys: held(s.hold) }, button = s.button === 'right' ? 2 : 0
        return [{ event: { do: 'move', ...at }, pause: 120 }, ...Array.from({ length: s.times }, () => [
          { event: { do: 'down' as const, ...at, button }, pause: 60 }, { event: { do: 'up' as const, button }, pause: 60 }]).flat(), { pause: 200 }]
      }
      case 'drag': {
        const keys = held(s.hold), on = (part: number) => ({ x: Math.round(s.x + (s.to_x - s.x) * part), y: Math.round(s.y + (s.to_y - s.y) * part), keys }), parts = 12
        return [{ event: { do: 'move', ...on(0) }, pause: 120 }, { event: { do: 'down', ...on(0), button: 0 }, pause: 80 },
          ...Array.from({ length: parts }, (_, i) => ({ event: { do: 'move' as const, ...on((i + 1) / parts) }, pause: 30 })), { event: { do: 'up', button: 0 }, pause: 200 }]
      }
    }
  })
}
