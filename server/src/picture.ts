// Draws the spectrum of a sound as a PNG file, with its axes and a legend.
import { deflateSync } from 'node:zlib'

export const columns = 690, rows = 760, lowest = 20, highest = 20000  // of the spectrum. Rows count from the lowest frequency up
const wide = 1600, high = 900, left = 100, top = 60, cell = 2, floor = 100  // the darkest colour is -100 dB
const shades = 60, ink = 1, faint = 2, firstShade = 3                 // places in the palette

// Letters of 5 x 7 dots from space to ~, a byte for each column with the top dot in the lowest bit.
const letters: Uint8Array[] = '0000000000 00005f0000 0007000700 147f147f14 242a7f2a12 2313086462 3649562050 0008070300 001c224100 0041221c00 2a1c7f1c2a 08083e0808 0080703000 0808080808 0000606000 2010080402 3e5149453e 00427f4000 7249494946 2141494d33 1814127f10 2745454539 3c4a494931 4121110907 3649494936 464949291e 0000140000 0040340000 0008142241 1414141414 0041221408 0201590906 3e415d594e 7c1211127c 7f49494936 3e41414122 7f4141413e 7f49494941 7f09090901 3e41415173 7f0808087f 00417f4100 2040413f01 7f08142241 7f40404040 7f021c027f 7f0408107f 3e4141413e 7f09090906 3e4151215e 7f09192946 2649494932 03017f0103 3f4040403f 1f2040201f 3f4038403f 6314081463 0304780403 6159494d43 007f414141 0204081020 004141417f 0402010204 4040404040 0003070800 2054547840 7f28444438 3844444428 384444287f 3854545418 00087e0902 18a4a49c78 7f08040478 00447d4000 2040403d00 7f10284400 00417f4000 7c04780478 7c08040478 3844444438 fc18242418 18242418fc 7c08040408 4854545424 04043f4424 3c4040207c 1c2040201c 3c4030403c 4428102844 4c9090907c 4464544c44 0008364100 0000770000 0041360800 0201020402'.split(' ').map(h => Buffer.from(h, 'hex'))
const plain = (text: string) => [...text.replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/œ/g, 'oe').replace(/Œ/g, 'OE').normalize('NFKD').replace(/\p{M}/gu, '')].map(c => c >= ' ' && c <= '~' ? c : '?').join('')

const checks = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; ++k) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n })
function png(pixels: Uint8Array, palette: number[]): Uint8Array {
  const chunk = (name: string, data: Uint8Array) => {
    const b = Buffer.alloc(12 + data.length)
    b.writeUInt32BE(data.length, 0); b.write(name, 4, 'latin1'); b.set(data, 8)
    let sum = 0xffffffff
    for (let i = 4; i < 8 + data.length; ++i) sum = checks[(sum ^ b[i]) & 255] ^ (sum >>> 8)
    b.writeUInt32BE(~sum >>> 0, 8 + data.length)
    return b
  }
  const head = Buffer.alloc(13), lines = new Uint8Array((wide + 1) * high)
  head.writeUInt32BE(wide, 0); head.writeUInt32BE(high, 4); head.set([8, 3, 0, 0, 0], 8)
  for (let y = 0; y < high; ++y) lines.set(pixels.subarray(y * wide, (y + 1) * wide), y * (wide + 1) + 1)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('PLTE', Uint8Array.from(palette)), chunk('IDAT', deflateSync(lines, { level: 6 })), chunk('IEND', new Uint8Array(0))])
}

// From black over violet and orange to a light yellow, always brighter.
const stops = [[0, 0, 4], [40, 17, 89], [114, 31, 129], [183, 55, 121], [241, 96, 93], [254, 176, 120], [252, 253, 191]]
const colours = Array.from({ length: shades }, (_, i) => { const at = i / (shades - 1) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(at)); return stops[k].map((c, j) => Math.round(c + (stops[k + 1][j] - c) * (at - k))) })

// `levels` are half decibels below 0, row by row. The sound lasts `seconds` and begins at `from`.
export function drawSpectrum(levels: Uint8Array, title: string, from: number, seconds: number): Uint8Array {
  const pixels = new Uint8Array(wide * high), right = left + columns * cell, bottom = top + rows
  const box = (x: number, y: number, w: number, h: number, colour: number) => { for (let j = Math.max(0, y); j < Math.min(high, y + h); ++j) pixels.fill(colour, j * wide + Math.max(0, x), j * wide + Math.min(wide, x + w)) }
  const write = (text: string, x: number, y: number, size: number, side: 'left' | 'middle' | 'right' = 'left') => {
    const words = plain(text), length = words.length * 6 * size - size
    x = Math.round(side === 'left' ? x : side === 'middle' ? x - length / 2 : x - length)
    for (const c of words) { letters[c.charCodeAt(0) - 32].forEach((dots, i) => { for (let j = 0; j < 8; ++j) if (dots >> j & 1) box(x + i * size, y + j * size, size, size, ink) }); x += 6 * size }
  }
  const shade = (level: number) => firstShade + Math.max(0, Math.round((1 - level / (2 * floor)) * (shades - 1)))
  for (let r = 0; r < rows; ++r) for (let c = 0; c < columns; ++c) box(left + c * cell, bottom - 1 - r, cell, 1, shade(levels[r * columns + c]))

  const most = Math.floor((wide - 2 * 20) / 18)
  write(title.length > most ? `${title.slice(0, most - 3)}...` : title, 20, 18, 3)
  for (const hz of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const y = bottom - Math.round(rows * Math.log(hz / lowest) / Math.log(highest / lowest))
    box(left - 8, Math.min(bottom - 1, y), 8, 2, ink)
    for (let x = left; x < right; x += 12) if (hz > lowest && hz < highest) box(x, y, 2, 1, faint)
    write(String(hz), left - 14, Math.min(bottom - 8, y - 6), 2, 'right')
  }
  write('Hz', left - 14, bottom + 14, 2, 'right')
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120].find(s => seconds / s <= 12) ?? 300, digits = step < 0.1 ? 2 : step < 1 ? 1 : 0
  for (let n = Math.ceil(from / step - 1e-6); n * step <= from + seconds + 1e-6; ++n) {
    const x = left + Math.round((n * step - from) / seconds * columns * cell)
    box(x, bottom, 2, 8, ink)
    write((n * step).toFixed(digits), x, bottom + 14, 2, 'middle')
  }
  write('seconds', (left + right) / 2, bottom + 40, 2, 'middle')
  for (let i = 0; i < rows; ++i) box(right + 30, top + i, 24, 1, shade(Math.round(2 * floor * i / rows)))
  for (let db = 0; db <= floor; db += 10) write(db ? `-${db}` : '0', right + 62, Math.min(bottom - 14, Math.max(top, top + Math.round(rows * db / floor) - 7)), 2)
  write('dB', right + 30, top - 20, 2)
  return png(pixels, [16, 16, 24, 235, 235, 235, 110, 110, 130, ...colours.flat()])
}
