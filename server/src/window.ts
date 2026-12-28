// Puts the window of a plugin together from the parts that the plugin program sends (see plugin-host/PROTOCOL.md), for Claude.
import jpeg from 'jpeg-js'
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

  // The window with its open menus and dialogs, as a JPEG file.
  file(): { wide: number; high: number; data: Uint8Array } {
    const left = Math.min(...this.#panes.map(p => p.x)), top = Math.min(...this.#panes.map(p => p.y))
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
