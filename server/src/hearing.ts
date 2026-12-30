// What Claude gets instead of ears: the pitch, the harmonics, the brightness and the attack of a sound, and a picture of its spectrum.
// It takes the sound sample by sample, so that a long render never has to be in memory.
import { drawSpectrum, columns, highest, lowest, rows } from './picture.ts'

export type Note = [start: number, length: number, pitch: number]  // seconds from the start of the project
export type Listening = { analysis: boolean; spectrogram: boolean; title: string }
export type Analysis = {
  analysed: { from: number; to: number } | null  // the note that pitch, harmonics and attack are about, in seconds of the project
  fundamental_hz: number | null
  note: string | null                 // the nearest one, and how far away it is in cents. C4 is MIDI note 60
  written_note: string | null         // what the project plays there
  cents_from_written: number | null
  harmonics_db: (number | null)[] | null  // against the fundamental, which is the first. null is weaker than -70 dB against the strongest
  brightness_hz: number | null        // the centre of the power spectrum of everything that was rendered
  attack_ms: number | null            // from 10 to 90 % of the highest level of the note
  attack_precision_ms: number | null  // the level is an average over this time
  remark?: string                     // why something is null
}
export type Heard = { analysis?: Analysis; spectrogram?: Uint8Array }

const rate = 48000, millisecond = rate / 1000

export class Fft {
  readonly size: number
  #cos: Float64Array; #sin: Float64Array; #swap: Uint32Array
  constructor(size: number) {
    this.size = size
    this.#cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos(2 * Math.PI * i / size))
    this.#sin = Float64Array.from({ length: size / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / size))
    this.#swap = new Uint32Array(size)
    for (let i = 1; i < size; ++i) this.#swap[i] = (this.#swap[i >> 1] >> 1) | (i & 1 ? size >> 1 : 0)
  }
  run(re: Float64Array, im: Float64Array) {
    const n = this.size, cos = this.#cos, sin = this.#sin
    for (let i = 0; i < n; ++i) {
      const j = this.#swap[i]
      if (j > i) { const a = re[i], b = im[i]; re[i] = re[j]; im[i] = im[j]; re[j] = a; im[j] = b }
    }
    for (let half = 1; half < n; half *= 2) {
      const step = n / (2 * half)
      for (let from = 0; from < n; from += 2 * half)
        for (let k = 0, w = 0; k < half; ++k, w += step) {
          const a = from + k, b = a + half, x = re[b] * cos[w] - im[b] * sin[w], y = re[b] * sin[w] + im[b] * cos[w]
          re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y
        }
    }
  }
}

// The power at each frequency, averaged over left and right. A sine has the square of its amplitude at its top.
class Spectrum {
  readonly size: number
  readonly power: Float64Array
  #fft: Fft; #window: Float64Array; #scale: number; #re: Float64Array; #im: Float64Array
  constructor(size: number, length = size, shape: number[] = [0.5, 0.5]) {  // Hann, unless there are more terms
    this.size = size; this.#fft = new Fft(size); this.power = new Float64Array(size / 2)
    this.#window = Float64Array.from({ length }, (_, i) => shape.reduce((sum, a, k) => sum + (k % 2 ? -a : a) * Math.cos(2 * Math.PI * k * (i + 0.5) / length), 0))
    this.#scale = 1 / this.#window.reduce((a, b) => a + b) ** 2  // twice the usual 1/4 for each side of the spectrum and for left and right
    this.#re = new Float64Array(size); this.#im = new Float64Array(size)
  }
  // Reads its window from `from` on. The arrays go round, so their size is a power of two, or the window lies inside.
  look(left: Float32Array, right: Float32Array, from: number, mask = -1) {
    const re = this.#re.fill(0), im = this.#im.fill(0), n = this.size, w = this.#window
    for (let i = 0; i < w.length; ++i) { const at = (from + i) & mask; re[i] = left[at] * w[i]; im[i] = right[at] * w[i] }
    this.#fft.run(re, im)
    for (let k = 0; k < n / 2; ++k) { const m = (n - k) % n; this.power[k] = (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) * this.#scale }
    return this.power
  }
}

// Long windows tell low harmonics apart, and short ones show when a sound begins. Between two sizes the picture fades over an octave.
const sizes = [16384, 8192, 4096, 2048], borders = [160, 640, 2560]
type Lens = { spectrum: Spectrum; share: Float64Array; first: number; last: number }

class Painter {
  readonly levels = new Uint8Array(columns * rows).fill(255)  // half decibels below 0
  #lenses: Lens[]; #low: Float64Array; #total: number; #frames: number; #sum = new Float64Array(rows)
  next = 0  // the middle of the next look, in samples
  #n = 0
  constructor(total: number) {
    this.#total = total
    this.#frames = Math.max(1, Math.round(total / columns / 2048))
    this.next = this.#middle(0)
    this.#low = Float64Array.from({ length: rows + 1 }, (_, r) => lowest * (highest / lowest) ** (r / rows))
    this.#lenses = sizes.map((size, i) => {
      const share = Float64Array.from({ length: rows }, (_, r) => {
        const octaves = (hz: number) => Math.log2(this.#low[r] / hz), fade = (x: number) => Math.max(0, Math.min(1, x + 0.5))
        return (i ? fade(octaves(borders[i - 1])) : 1) * (i < borders.length ? 1 - fade(octaves(borders[i])) : 1)
      })
      return { spectrum: new Spectrum(size), share, first: share.findIndex(s => s > 0), last: share.findLastIndex(s => s > 0) }
    })
  }
  #middle(n: number) { return n < columns * this.#frames ? Math.floor((n + 0.5) * this.#total / (columns * this.#frames)) : Infinity }
  look(left: Float32Array, right: Float32Array, mask: number) {
    const sum = this.#sum.fill(0)
    for (const { spectrum, share, first, last } of this.#lenses) {
      const power = spectrum.look(left, right, this.next - spectrum.size / 2, mask), bin = spectrum.size / rate
      for (let r = first; r <= last; ++r) {
        const from = Math.ceil(this.#low[r] * bin), to = Math.min(power.length - 1, Math.floor(this.#low[r + 1] * bin))
        let p = 0
        if (to >= from) for (let k = from; k <= to; ++k) p = Math.max(p, power[k])
        else { const at = Math.min(power.length - 1.001, (this.#low[r] + this.#low[r + 1]) / 2 * bin), k = Math.floor(at); p = power[k] + (power[k + 1] - power[k]) * (at - k) }
        sum[r] += share[r] * 10 * Math.log10(p + 1e-14)
      }
    }
    const column = Math.floor(this.#n / this.#frames)
    for (let r = 0; r < rows; ++r) { const at = r * columns + column; this.levels[at] = Math.min(this.levels[at], Math.max(0, Math.min(255, Math.round(-2 * sum[r])))) }
    this.next = this.#middle(++this.#n)
  }
}

type Take = { from: number; to: number; pitch?: number; clean: boolean; left: Float32Array; right: Float32Array; have: number; energy: number }  // from and to in samples of the render
const noise = new Float32Array(0)

// Notes that nothing else sounds with, the best ones first.
function lonely(notes: Note[], from: number, total: number): Take[] {
  const all = notes.map(([start, length, pitch]) => ({ from: Math.round((start - from) * rate), to: Math.round((start + length - from) * rate), pitch })).sort((a, b) => a.from - b.from || b.to - a.to)
  const found: Take[] = []
  let busy = -Infinity, before: (typeof all)[number] | undefined
  all.forEach((n, i) => {
    const twin = before && n.from - before.from < 5 * millisecond && n.pitch === before.pitch  // two layers play the same note
    if (twin) { busy = Math.max(busy, n.to); return }
    let j = i + 1
    while (j < all.length && all[j].from - n.from < 5 * millisecond && all[j].pitch === n.pitch) ++j
    const start = Math.max(n.from, busy, 0), end = Math.min(n.to, all[j]?.from ?? Infinity, total, start + 3 * rate)
    if (end - start >= 0.1 * rate) found.push({ from: start, to: end, pitch: n.pitch, clean: start === n.from && start - busy >= 0, left: noise, right: noise, have: 0, energy: 0 })
    busy = Math.max(busy, n.to); before = n
  })
  const worth = (t: Take) => Math.min(t.to - t.from, 1.5 * rate) / rate + (t.clean ? 0.5 : 0)
  return found.sort((a, b) => worth(b) - worth(a)).slice(0, 6).sort((a, b) => a.from - b.from)
}

export class Ear {
  #wish: Listening; #from: number; #total: number; #notes: Note[]
  #left = new Float32Array(1 << 16); #right = new Float32Array(1 << 16); #count = 0
  #painter: Painter | undefined
  #latest: [Float32Array, Float32Array] = [new Float32Array(4096), new Float32Array(4096)]  // used again, because a long render would leave much behind
  #colour = new Spectrum(4096); #colours = new Float64Array(2048)
  #power = 0; #levels: Float32Array
  #takes: Take[] = []; #taking = 0; #written: boolean; #piece: Take | undefined

  // `from` is where the render begins in the project, and `notes` are those that are heard in it, as far as the project knows.
  constructor(wish: Listening, from: number, samples: number, notes: Note[]) {
    this.#wish = wish; this.#from = from; this.#total = samples
    this.#notes = notes.filter(([start, length]) => (start + length - from) * rate > 0 && (start - from) * rate < samples)
    if (wish.spectrogram) this.#painter = new Painter(samples)
    this.#levels = new Float32Array(wish.analysis ? Math.ceil(samples / millisecond) : 0)
    this.#written = this.#notes.length > 0
    if (wish.analysis && this.#written) this.#takes = lonely(this.#notes, from, samples)
    for (const t of this.#takes) { t.left = new Float32Array(t.to - t.from); t.right = new Float32Array(t.to - t.from) }
  }

  add(l: number, r: number) {
    const mask = this.#left.length - 1, n = this.#count
    this.#left[n & mask] = l; this.#right[n & mask] = r
    if (this.#wish.analysis && n < this.#total) this.#measure(l, r, n)
    this.#count = n + 1
    while (this.#painter && this.#painter.next + sizes[0] / 2 <= this.#count) this.#painter.look(this.#left, this.#right, mask)
  }

  #measure(l: number, r: number, n: number) {
    this.#power += (l * l + r * r) / 2
    if (n % millisecond === millisecond - 1) { this.#levels[(n - n % millisecond) / millisecond] = this.#power / millisecond; this.#power = 0 }
    if (n % 4096 === 4095 || n === this.#total - 1) {  // the last look has silence behind it
      const size = n % 4096 + 1, power = this.#colour.look(...this.#recent(size), 0)
      for (let k = 0; k < power.length; ++k) this.#colours[k] += power[k]
    }
    if (this.#written) {
      while (this.#taking < this.#takes.length && n >= this.#takes[this.#taking].to) ++this.#taking
      const t = this.#takes[this.#taking]
      if (t && n >= t.from) { t.left[n - t.from] = l; t.right[n - t.from] = r }
      return
    }
    // Nobody wrote notes, so the loudest half seconds are looked at.
    const p = this.#piece ??= { from: n, to: n + rate / 2, clean: true, left: new Float32Array(rate / 2), right: new Float32Array(rate / 2), have: 0, energy: 0 }
    p.left[p.have] = l; p.right[p.have++] = r; p.energy += l * l + r * r
    if (n + 1 < p.to && n < this.#total - 1) return
    p.to = n + 1; this.#piece = undefined
    this.#takes.push(p); this.#takes.sort((a, b) => b.energy - a.energy); this.#takes.length = Math.min(this.#takes.length, 8)
  }
  #recent(size: number): [Float32Array, Float32Array] {
    const [l, r] = this.#latest, mask = this.#left.length - 1
    for (let i = 0; i < size; ++i) { const at = (this.#count + 1 - size + i) & mask; l[i] = this.#left[at]; r[i] = this.#right[at] }
    l.fill(0, size); r.fill(0, size)
    return this.#latest
  }

  result(): Heard {
    const out: Heard = {}
    if (this.#wish.analysis) out.analysis = this.#analyse()
    if (this.#painter) {
      for (let i = 0; i <= sizes[0]; ++i) this.add(0, 0)
      out.spectrogram = drawSpectrum(this.#painter.levels, this.#wish.title, this.#from, this.#total / rate)
    }
    return out
  }

  #analyse(): Analysis {
    const seconds = (samples: number) => Math.round((this.#from + samples / rate) * 1000) / 1000
    const out: Analysis = { analysed: null, fundamental_hz: null, note: null, written_note: null, cents_from_written: null, harmonics_db: null, brightness_hz: null, attack_ms: null, attack_precision_ms: null }
    if (!this.#levels.some(p => p > 1e-10)) return { ...out, remark: 'it is silent' }
    let all = 0, centre = 0
    for (let k = 1; k < this.#colours.length; ++k) { all += this.#colours[k]; centre += this.#colours[k] * k * rate / 4096 }
    out.brightness_hz = all ? Math.round(centre / all) : null

    let best: { take: Take; tone: Tone } | undefined
    for (const take of this.#takes) {
      const tone = toneOf(take.left, take.right, take.to - take.from)
      if (tone && (!best || tone.sure > best.tone.sure)) best = { take, tone }
    }
    const loudest = (from = 0, to = this.#levels.length) => { let at = from; for (let i = from; i < to; ++i) if (this.#levels[i] > this.#levels[at]) at = i; return at }
    if (!best) {
      const attack = this.#attack(10, loudest())
      return { ...out, ...attack.found, ...(attack.at ? { analysed: { from: seconds(attack.at.from), to: seconds(attack.at.to) } } : {}),
        remark: `${this.#written && !this.#takes.length ? 'no note sounds by itself' : 'no single pitch was found: a chord, a mix, noise, or a sound that is too short'}. Choose "from" and "to" around one note${this.#written ? '' : ', or one track'}. The attack is that of the loudest moment` }
    }
    const { take, tone } = best, f = tone.hz, named = nameOf(f)
    const attack = take.pitch === undefined ? this.#attack(Math.min(50, Math.max(5, Math.ceil(1000 / f))), loudest(Math.floor(take.from / millisecond), Math.floor(take.to / millisecond)))
      : take.clean ? this.#attack(Math.min(50, Math.max(5, Math.ceil(1000 / f))), undefined, take) : {}
    return {
      ...out, ...attack.found, analysed: { from: seconds(take.from), to: seconds(take.to) }, fundamental_hz: Math.round(f * 100) / 100, note: named, harmonics_db: tone.harmonics,
      ...(take.pitch === undefined ? {} : { written_note: nameOf(440 * 2 ** ((take.pitch - 69) / 12)), cents_from_written: Math.round(1200 * Math.log2(f / 440) + 100 * (69 - take.pitch)) }),
      ...(attack.found ? {} : { remark: 'the attack is not known, because something else still sounded, or the render begins inside the sound' }),
    }
  }

  // Looks inside a written note, or goes back from `peak` (in milliseconds) to where the sound began.
  #attack(smooth: number, peak?: number, take?: Take): { found?: { attack_ms: number; attack_precision_ms: number }; at?: { from: number; to: number } } {
    const levels = this.#levels, half = Math.floor(smooth / 2), level = (i: number) => { let sum = 0; for (let k = i - half; k <= i - half + smooth - 1; ++k) sum += levels[k] ?? 0; return Math.sqrt(sum / smooth) }
    let from: number, to: number, most = 0
    if (take) { from = Math.floor(take.from / millisecond) - smooth; to = Math.ceil(take.to / millisecond) }
    else { from = Math.max(-smooth, peak! - 10_000); to = peak! + 1 }
    const line = Array.from({ length: Math.max(0, to - from) }, (_, i) => level(from + i))
    let start = 0
    if (take) most = Math.max(...line)
    else {
      most = line[line.length - 1]
      for (start = line.length - 1; start > 0 && line[start] >= 0.1 * most; --start) most = Math.max(most, line[start])
    }
    if (!(line[start] < 0.1 * most) || (from + start < 0 && this.#from > 0 && !take)) return {}
    const crossing = (goal: number, after: number) => { let i = after; while (i < line.length && line[i] < goal) ++i; return i ? i - 1 + (goal - line[i - 1]) / (line[i] - line[i - 1]) : 0 }
    const a = crossing(0.1 * most, start + 1), b = crossing(0.9 * most, Math.max(1, Math.floor(a)))
    return { found: { attack_ms: Math.max(0, Math.round(b - a)), attack_precision_ms: smooth }, at: { from: Math.max(0, (from + a) * millisecond), to: Math.min(this.#total, to * millisecond) } }
  }
}

const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
function nameOf(hz: number): string {
  const exact = 69 + 12 * Math.log2(hz / 440), key = Math.round(exact), cents = Math.round((exact - key) * 100)
  return `${names[((key % 12) + 12) % 12]}${Math.floor(key / 12) - 1}${cents ? ` ${cents > 0 ? '+' : ''}${cents} cents` : ''}`
}

type Tone = { hz: number; harmonics: (number | null)[]; sure: number }

// Finds the one pitch that explains the peaks of the spectrum, or nothing. The fundamental itself may be weak, as in low brass.
export function toneOf(left: Float32Array, right: Float32Array, length: number): Tone | undefined {
  const skip = Math.min(length >> 2, 4800), size = Math.min(16384, length - skip), full = 32768
  if (size < 2048) return
  const spectrum = new Spectrum(full, size, [0.35875, 0.48829, 0.14128, 0.01168]), power = new Float64Array(full / 2), bin = rate / full  // Blackman-Harris: a strong peak hides nothing beside it
  const looks = Math.max(1, Math.ceil((length - skip - size) / (size / 2)) + 1)
  for (let i = 0; i < looks; ++i) spectrum.look(left, right, skip + (looks > 1 ? Math.floor(i * (length - skip - size) / (looks - 1)) : 0)).forEach((p, k) => { power[k] += p / looks })
  const blur = 4 * rate / size  // half of the width of a peak, in Hz
  const reach = Math.ceil(blur / bin / 2)
  let peaks: { hz: number; size: number }[] = []
  for (let k = Math.ceil(20 / bin); k < power.length - 1 - reach; ++k) {
    const p = power[k]
    if (p < 1e-12 || p <= power[k - 1] || p < power[k + 1]) continue
    let top = true
    for (let j = Math.max(0, k - reach); j <= k + reach; ++j) top &&= power[j] <= p
    if (!top) continue
    const [a, b, c] = [power[k - 1], p, power[k + 1]].map(x => Math.log(x + 1e-30))
    peaks.push({ hz: (k + (a - c) / (2 * (a - 2 * b + c))) * bin, size: Math.sqrt(p) })
  }
  peaks.sort((a, b) => b.size - a.size)
  if (!peaks.length) return
  const most = peaks[0].size, present = peaks.filter(p => p.size > most * 0.0056)  // -45 dB
  peaks = present.filter(p => p.size > most * 0.03).slice(0, 60)                   // -30 dB
  const whole = peaks.reduce((n, p) => n + p.size, 0)

  let best: { hz: number; score: number; explained: number } | undefined
  for (const { hz } of peaks.slice(0, 8)) for (let k = 1; k <= 10; ++k) {
    let f = hz / k
    if (f < Math.max(20, blur) || f > 5000) continue
    const fits = (p: { hz: number }) => { const n = Math.round(p.hz / f); return n > 0 && Math.abs(p.hz - n * f) < Math.min(0.15 * f, Math.max(0.0116 * p.hz, 0.2 * blur)) }
    for (let again = 0; again < 2; ++again) {
      let top = 0, under = 0
      for (const p of peaks) if (fits(p)) { const n = Math.round(p.hz / f); top += p.size * n * p.hz; under += p.size * n * n }
      if (under) f = top / under
    }
    const explained = peaks.filter(fits).reduce((n, p) => n + p.size, 0) / whole
    const has = new Set(present.filter(fits).map(p => Math.round(p.hz / f)))
    const last = Math.min(16, Math.max(1, ...peaks.filter(fits).map(p => Math.round(p.hz / f))))
    // Two or three notes of a chord are harmonics of a pitch that nobody plays. A real one has the harmonics between, too.
    if (!has.has(1) && ![2, 3, 4, 5].every(n => has.has(n))) continue
    let covered = 0
    for (let n = 1; n <= last; ++n) covered += has.has(n) ? 1 : 0
    const score = explained * (0.5 + 0.5 * covered / last)
    if (explained >= 0.85 && (!best || score > best.score)) best = { hz: f, score, explained }
  }
  if (!best) return
  const f = best.hz, strength = Array.from({ length: Math.min(16, Math.floor(20000 / f)) }, (_, i) => {
    const middle = (i + 1) * f, around = Math.min(0.45 * f, Math.max(blur, 0.02 * middle))
    let sum = 0
    for (let k = Math.max(1, Math.ceil((middle - around) / bin)); k <= Math.min(power.length - 1, (middle + around) / bin); ++k) sum += power[k]
    return sum
  }), strongest = Math.max(...strength)
  return { hz: f, sure: best.score, harmonics: strength.map(s => s < strongest * 1e-7 ? null : Math.round(100 * Math.log10(s / strength[0])) / 10) }
}
