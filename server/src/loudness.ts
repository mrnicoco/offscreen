// Measures what the engine calculated: loudness (ITU-R BS.1770), peak and silences.

export type Measure = {
  seconds: number
  loudness: number | null             // LUFS over the whole file, or null for silence
  peak: number | null                 // dB, of the samples
  loudest: { at: number; loudness: number } | null  // over 3 seconds
  silences: { from: number; to: number }[]          // below -60 dB for half a second or more
}

const rate = 48000, step = rate / 10
const db = (x: number) => 10 * Math.log10(x)

class Weighting {  // how the ear judges the parts of a sound
  #s = [0, 0, 0, 0]
  run(x: number): number {
    const s = this.#s
    const y = 1.53512485958697 * x + s[0]
    s[0] = -2.69169618940638 * x + 1.69065929318241 * y + s[1]
    s[1] = 1.19839281085285 * x - 0.73248077421585 * y
    const z = y + s[2]
    s[2] = -2 * y + 1.99004745483398 * z + s[3]
    s[3] = y - 0.99007225036621 * z
    return z
  }
}

export class Meter {
  #left = new Weighting(); #right = new Weighting()
  #tenths: number[] = []; #peaks: number[] = []
  #power = 0; #peak = 0; #count = 0

  add(l: number, r: number) {
    const a = this.#left.run(l), b = this.#right.run(r)
    this.#power += a * a + b * b
    this.#peak = Math.max(this.#peak, Math.abs(l), Math.abs(r))
    if (++this.#count % step === 0) {
      this.#tenths.push(this.#power / step); this.#peaks.push(this.#peak)
      this.#power = this.#peak = 0
    }
  }

  result(): Measure {
    const t = this.#tenths
    const over = (n: number) => Array.from({ length: Math.max(0, t.length - n + 1) }, (_, i) => t.slice(i, i + n).reduce((a, b) => a + b, 0) / n)
    const level = (p: number) => -0.691 + db(p)
    const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length
    const loud = over(4).filter(p => level(p) > -70)
    const gated = loud.filter(p => level(p) > level(mean(loud)) - 10)
    const threes = over(30), top = threes.reduce((best, p, i) => (p > threes[best] ? i : best), 0)
    const peak = this.#peaks.reduce((a, b) => Math.max(a, b), this.#peak)
    const silences: Measure['silences'] = []
    for (let i = 0, from = -1; i <= this.#peaks.length; ++i) {
      const quiet = i < this.#peaks.length && this.#peaks[i] < 0.001
      if (quiet && from < 0) from = i
      if (!quiet && from >= 0) { if (i - from >= 5) silences.push({ from: from / 10, to: i / 10 }); from = -1 }
    }
    const round = (x: number) => Math.round(x * 10) / 10
    return {
      seconds: this.#count / rate, loudness: gated.length ? round(level(mean(gated))) : null, peak: peak > 0 ? round(20 * Math.log10(peak)) : null,
      loudest: threes.length && level(threes[top]) > -70 ? { at: top / 10, loudness: round(level(threes[top])) } : null, silences,
    }
  }
}

// Measures several sections of one sound at once. Their times are seconds from the beginning of the sound.
export class Sections {
  #parts: { from: number; to: number; meter: Meter }[]
  #count = 0
  constructor(sections: { from: number; to: number }[]) { this.#parts = sections.map(s => ({ from: Math.round(s.from * rate), to: Math.round(s.to * rate), meter: new Meter() })) }
  add(l: number, r: number) {
    const n = this.#count++
    for (const p of this.#parts) if (n >= p.from && n < p.to) p.meter.add(l, r)
  }
  result(): Measure[] { return this.#parts.map(p => p.meter.result()) }
}
