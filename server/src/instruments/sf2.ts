// Reads SoundFonts: SF2, and SF3, whose recordings are compressed. The format is described in the "SoundFont Technical
// Specification 2.04".
import type { Obj } from '../address.ts'
import { type Decode, type Found, free, groupsOf, type Made, type Region, round, slide, slug, velocities } from './groups.ts'

type Values = Map<number, number>
type Bag = { values: Values; keys: [number, number]; loudness: [number, number]; to?: number }
type Sample = { name: string; from: number; to: number; loop: [number, number]; rate: number; key: number; cents: number; link: number; type: number }

// The numbers of the generators in the file.
const g = { startFine: 0, endFine: 1, loopStartFine: 2, loopEndFine: 3, startCoarse: 4, modLfoPitch: 5, vibLfoPitch: 6, modEnvPitch: 7, cutoff: 8, resonance: 9, modEnvCutoff: 11, endCoarse: 12, modLfoVolume: 13, pan: 17,
  modLfoDelay: 21, modLfoRate: 22, vibLfoDelay: 23, vibLfoRate: 24, modAttack: 26, modDecay: 28, modSustain: 29, modRelease: 30, attack: 34, hold: 35, decay: 36, sustain: 37, release: 38, instrument: 41, keys: 43, loudness: 44,
  loopStartCoarse: 45, attenuation: 48, loopEndCoarse: 50, coarseTune: 51, fineTune: 52, sample: 53, modes: 54, tracking: 56, choke: 57, root: 58 }
const standard: Record<number, number> = { [g.cutoff]: 13500, [g.modLfoDelay]: -12000, [g.vibLfoDelay]: -12000, [g.modAttack]: -12000, [g.modDecay]: -12000, [g.modRelease]: -12000, [g.attack]: -12000, [g.hold]: -12000, [g.decay]: -12000, [g.release]: -12000, [g.tracking]: 100 }
const seconds = (timecents: number) => 2 ** (timecents / 1200)

export async function sf2(file: Blob, decode?: Decode): Promise<Found[]> {
  const view = async (from: number, size: number) => new DataView(await file.slice(from, from + size).arrayBuffer())
  const word = (d: DataView, at: number, size = 4) => { let s = ''; for (let i = 0; i < size && d.getUint8(at + i); ++i) s += String.fromCharCode(d.getUint8(at + i)); return s.trim() }
  const top = file.size > 12 ? await view(0, 12) : undefined
  if (!top || word(top, 0) !== 'RIFF' || word(top, 8) !== 'sfbk') throw new Error('this is not a SoundFont')
  const parts = new Map<string, { from: number; size: number }>()
  for (let at = 12; at + 12 <= file.size;) {
    const list = await view(at, 12), size = list.getUint32(4, true)
    for (let p = at + 12; p + 8 <= at + 8 + size;) { const d = await view(p, 8), n = d.getUint32(4, true); parts.set(word(d, 0), { from: p + 8, size: n }); p += 8 + n + (n & 1) }
    at += 8 + size + (size & 1)
  }
  const part = async (name: string) => { const p = parts.get(name); if (!p) throw new Error(`the SoundFont has no "${name}"`); return view(p.from, p.size) }
  const smpl = parts.get('smpl'), sm24 = parts.get('sm24')
  if (!smpl) throw new Error('the SoundFont holds no recordings')
  const [phdr, pbag, pgen, inst, ibag, igen, shdr] = await Promise.all(['phdr', 'pbag', 'pgen', 'inst', 'ibag', 'igen', 'shdr'].map(part))

  const samples: Sample[] = Array.from({ length: Math.floor(shdr.byteLength / 46) - 1 }, (_, i) => {
    const at = i * 46, u = (o: number) => shdr.getUint32(at + o, true)
    return { name: word(shdr, at, 20), from: u(20), to: u(24), loop: [u(28), u(32)], rate: u(36), key: shdr.getUint8(at + 40), cents: shdr.getInt8(at + 41), link: shdr.getUint16(at + 42, true), type: shdr.getUint16(at + 44, true) }
  })
  // The zones of a preset or an instrument, with what the first one sets for all.
  const bagsOf = (bags: DataView, gens: DataView, from: number, to: number, end: number): Bag[] => {
    let all: Bag | undefined
    const out: Bag[] = []
    for (let b = from; b < to; ++b) {
      const bag: Bag = { values: new Map(all?.values), keys: all?.keys ?? [0, 127], loudness: all?.loudness ?? [0, 127] }
      for (let i = bags.getUint16(b * 4, true); i < bags.getUint16(b * 4 + 4, true); ++i) {
        const type = gens.getUint16(i * 4, true)
        if (type === g.keys || type === g.loudness) bag[type === g.keys ? 'keys' : 'loudness'] = [gens.getUint8(i * 4 + 2), gens.getUint8(i * 4 + 3)]
        else if (type === end) bag.to = gens.getUint16(i * 4 + 2, true)
        else bag.values.set(type, gens.getInt16(i * 4 + 2, true))
      }
      if (bag.to !== undefined) out.push(bag); else if (b === from) all = bag
    }
    return out
  }

  // The recordings of a sample, or of the two sides of a stereo one, as a WAV file.
  const wav = (left: Sample, right?: Sample) => async (): Promise<Blob> => {
    const sides = right ? [left, right] : [left]
    if (left.type & 16) {  // SF3: a small Ogg file, which counts in bytes
      if (!decode) throw new Error('the recordings of an SF3 file can only be read in a browser')
      return decode(file.slice(smpl.from + left.from, smpl.from + left.to), `${left.name}.ogg`)
    }
    const deep = sm24 !== undefined && sm24.size * 2 >= smpl.size, bytes = deep ? 3 : 2, frames = Math.min(...sides.map(s => s.to - s.from)), size = frames * sides.length * bytes
    const out = new Uint8Array(44 + size), head = new DataView(out.buffer), text = (at: number, s: string) => { for (let i = 0; i < s.length; ++i) out[at + i] = s.charCodeAt(i) }
    text(0, 'RIFF'); head.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, sides.length, true); head.setUint32(24, left.rate, true)
    head.setUint32(28, left.rate * sides.length * bytes, true); head.setUint16(32, sides.length * bytes, true); head.setUint16(34, bytes * 8, true); text(36, 'data'); head.setUint32(40, size, true)
    for (const [i, s] of sides.entries()) {
      const high = new Uint8Array(await file.slice(smpl.from + s.from * 2, smpl.from + (s.from + frames) * 2).arrayBuffer()), low = deep ? new Uint8Array(await file.slice(sm24.from + s.from, sm24.from + s.from + frames).arrayBuffer()) : undefined
      for (let f = 0, at = 44 + i * bytes; f < frames; ++f, at += sides.length * bytes) { if (low) out[at] = low[f]; out[at + bytes - 2] = high[2 * f]; out[at + bytes - 1] = high[2 * f + 1] }
    }
    return new Blob([out])
  }

  const make = async (preset: Bag[]): Promise<Made> => {
    const used = new Set<string>(), names = new Map<string, string>(), sounds: Made['sounds'] = new Map(), regions: Region[] = [], left = new Set<string>()
    for (const outer of preset) {
      const at = outer.to! * 22, called = word(inst, at, 20)
      const zones = bagsOf(ibag, igen, inst.getUint16(at + 20, true), inst.getUint16(at + 42, true), g.sample)
      const paired = new Set<Bag>()
      for (const z of zones) {
        if (paired.has(z)) continue
        let s = samples[z.to!], other: Sample | undefined
        if (!s || s.type & 0x8000 || s.to <= s.from) { left.add('recordings of the ROM of a sound card'); continue }
        const keys = [Math.max(z.keys[0], outer.keys[0]), Math.min(z.keys[1], outer.keys[1])], loudness = [Math.max(z.loudness[0], outer.loudness[0]), Math.min(z.loudness[1], outer.loudness[1])]
        if (keys[0] > keys[1] || loudness[0] > loudness[1]) continue
        const value = (n: number) => (z.values.get(n) ?? standard[n] ?? 0) + (outer.values.get(n) ?? 0), own = (n: number) => z.values.get(n)
        // The other side of a stereo recording is a zone of its own, for the same keys.
        const kind = s.type & 7
        if ((kind === 2 || kind === 4) && !(s.type & 16)) {
          const twin = zones.find(y => y !== z && !paired.has(y) && y.to === s.link && samples[y.to]?.link === z.to && String(y.keys) === String(z.keys) && String(y.loudness) === String(z.loudness) && samples[y.to].rate === s.rate && (y.values.get(g.root) ?? -1) === (own(g.root) ?? -1))
          if (twin) { paired.add(twin); other = samples[twin.to!]; if (kind === 2) [s, other] = [other, s] }
        }
        const packed = (s.type & 16) !== 0, frames = s.to - s.from, key = `${s.from}-${other?.from ?? ''}`
        let name = names.get(key)
        if (!name) { name = `${free(slug(s.name.replace(other ? /[\s_-]*\(?[lr]\)?$/i : /$^/, '')) || 'sound', used)}.wav`; names.set(key, name); sounds.set(name, wav(s, other)) }
        const centre = own(g.root), root = centre !== undefined && centre >= 0 && centre < 128 ? centre : s.key < 128 ? s.key : 60
        const zone: Region['zone'] = { file: name, root }, group: Obj = {}
        if (keys[0] > 0 || keys[1] < 127) zone.keys = keys
        if (loudness[0] > 1 || loudness[1] < 127) zone.velocities = velocities(loudness[0], loudness[1])
        const tune = value(g.coarseTune) + (value(g.fineTune) + s.cents) / 100
        if (tune) zone.tune = round(tune)
        const level = -0.04 * value(g.attenuation)  // the cards that the format was made for turn down by this part of it, and all SoundFonts count on that
        if (level) zone.level_db = round(Math.max(-120, Math.min(48, level)))
        const pan = other ? outer.values.get(g.pan) ?? 0 : value(g.pan)
        if (pan) zone.pan = round(Math.max(-1, Math.min(1, pan / 500)))
        const from = value(g.startFine) + 32768 * value(g.startCoarse), to = frames + value(g.endFine) + 32768 * value(g.endCoarse)
        if (from > 0 && from < frames) zone.start = from
        if (to < frames && to > from) zone.end = to
        const mode = (own(g.modes) ?? 0) & 3
        if (mode === 1 || mode === 3) {
          const base = packed ? 0 : s.from, a = s.loop[0] - base + value(g.loopStartFine) + 32768 * value(g.loopStartCoarse), b = s.loop[1] - base + value(g.loopEndFine) + 32768 * value(g.loopEndCoarse)
          if (a >= 0 && b - a >= 2 && (packed || b <= frames)) zone.loop = { from: a, to: b, ...(mode === 3 ? { until_release: true } : {}) }
        }

        const set = (name: string, x: number, low: number, high: number, other: number) => { const v = round(Math.max(low, Math.min(high, x)), 3); if (v !== other) group[name] = v }
        if (own(g.choke)) group.choke = String(own(g.choke))
        set('key_tracking', value(g.tracking) / 100, 0, 2, 1)
        set('attack_s', seconds(value(g.attack)), 0.001, 60, 0.001)
        if (value(g.hold) > -7000) set('hold_s', seconds(value(g.hold)), 0, 60, 0)
        const quiet = Math.max(0, value(g.sustain)) / 10
        if (quiet) { set('decay_s', 0.6 * seconds(value(g.decay)), 0.001, 60, 0.5); set('sustain', quiet >= 90 ? 0 : 10 ** (-quiet / 20), 0, 1, 1) }  // the file counts until 100 dB below, and the engine until 60
        set('release_s', 0.6 * seconds(value(g.release)), 0.02, 60, 0.2)
        const cutoff = value(g.cutoff), opens = value(g.modEnvCutoff)
        if (cutoff < 13500 || opens < 0) {
          group.filter = 'lowpass'
          set('cutoff_hz', 8.176 * 2 ** (cutoff / 1200), 20, 20000, 20000)
          set('resonance', 1 - 1 / (1.414 * 10 ** (Math.max(0, value(g.resonance)) / 200)), 0, 0.98, 0)
          if (opens) {
            set('filter_octaves', opens / 1200, -10, 10, 0); set('filter_attack_s', seconds(value(g.modAttack)), 0, 60, 0.005); set('filter_decay_s', 0.6 * seconds(value(g.modDecay)), 0.001, 60, 0.5)
            set('filter_sustain', 1 - value(g.modSustain) / 1000, 0, 1, 0); set('filter_release_s', 0.6 * seconds(value(g.modRelease)), 0.001, 60, 0.3)
          }
        }
        const lfo = (id: string, depth: number, rate: number, delay: number): Obj[] => depth ? [{ id, type: 'lfo', every_note: true, rate_hz: round(8.176 * 2 ** (value(rate) / 1200), 3), depth: round(depth, 3), ...(value(delay) > -5000 ? { fade_in_s: round(seconds(value(delay)), 3) } : {}) }] : []
        const bends = [...lfo('vibrato', value(g.vibLfoPitch) / 100, g.vibLfoRate, g.vibLfoDelay), ...lfo('wobble', value(g.modLfoPitch) / 100, g.modLfoRate, g.modLfoDelay)], shakes = lfo('tremolo', value(g.modLfoVolume) / 10, g.modLfoRate, g.modLfoDelay)
        const { value: bend, modulators } = slide(value(g.modEnvPitch) / 100, seconds(value(g.modAttack)), 0.6 * seconds(value(g.modDecay)), 1 - value(g.modSustain) / 1000)
        if (bends.length || modulators.length || bend) group.pitch = { value: bend, modulators: [...bends, ...modulators] }
        if (shakes.length) group.level_db = { value: 0, modulators: shakes }
        regions.push({ label: called, group, zone })
      }
    }
    if (!regions.length) throw new Error('this instrument has no recordings')
    return { source: { type: 'sampler', groups: groupsOf(regions) }, sounds, remarks: left.size ? [`left out: ${[...left].join(', ')}`] : [] }
  }

  const presets = Array.from({ length: Math.floor(phdr.byteLength / 38) - 1 }, (_, i) => {
    const at = i * 38
    return { name: word(phdr, at, 20) || `Preset ${i + 1}`, program: phdr.getUint16(at + 20, true), bank: phdr.getUint16(at + 22, true), bags: bagsOf(pbag, pgen, phdr.getUint16(at + 24, true), phdr.getUint16(at + 62, true), g.instrument) }
  })
  return presets.filter(p => p.bags.length).sort((a, b) => a.bank - b.bank || a.program - b.program).map(p => ({ name: p.name, make: () => make(p.bags) }))
}

