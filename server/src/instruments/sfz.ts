// Reads SFZ, a text that says which recording plays for which key and velocity: sfzformat.com
import type { Obj } from '../address.ts'
import { type Decode, each, type Facts, facts, type Folder, type Found, groupsOf, type Made, type Region, round, slide, soundName, velocities } from './groups.ts'

type Codes = Map<string, string>

const known = /^(sample|default_path|key|(lo|hi)(key|vel|rand)|pitch_keycenter|pitch_keytrack|pitch_random|pitch_veltrack|transpose|tune|pitch|note_offset|octave_offset|(global_|master_|group_)?volume|amplitude|pan|amp_veltrack|amp_random|amp_keytrack|amp_keycenter|rt_decay|ampeg_(attack|hold|decay|sustain|release)|cutoff|resonance|fil_(type|veltrack|keytrack|keycenter)|fileg_(attack|decay|sustain|release|depth)|pitcheg_(attack|decay|sustain|release|depth)|trigger|loop_?mode|loop_?start|loop_?end|loop_?crossfade|loop_?type|offset|end|direction|seq_(length|position)|group|off_by|off_mode|polyphony|note_polyphony|sw_(last|lokey|hikey|default|label)|(group|region|master|global)_label|xf(in|out)_(lo|hi)(vel|key|cc\d+)|(lo|hi)cc\d+|on_(lo|hi)cc\d+|set_cc\d+|pitchlfo_(freq|depth|delay|fade)|amplfo_(freq|depth|delay|fade))$/
const silent = /^(ampeg_dynamic|ampeg_delay|hint_.*|label_.*|image|bend_(up|down|step)|bend(up|down)|delay|sw_vel|sw_previous|off_time|xf_(key|vel|cc)curve|(lo|hi)(chan|bend|bpm|prog|chanaft)|output|width|position|effect[12]|offset_random|delay_random|count)$/  // of little weight for the sound

const comments = (text: string) => text.replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '').replace(/\r/g, '')
const plain = (path: string) => {  // with the folders written out, and "/" between them
  const out: string[] = []
  for (const p of path.replace(/\\/g, '/').split('/')) if (p === '..') out.pop(); else if (p && p !== '.') out.push(p)
  return out.join('/')
}

export const sfzNames = (folder: Folder) => folder.names.filter(n => /\.sfz$/i.test(n))

// Every SFZ file of a folder is an instrument.
export function sfz(folder: Folder, decode?: Decode): Found[] {
  const byName = new Map(folder.names.map(n => [n.toLowerCase(), n]))  // the case of a name often differs, because it doesn't matter on Windows
  return sfzNames(folder).map(name => ({ name: name.split('/').at(-1)!.replace(/\.sfz$/i, ''), make: () => make(folder, byName, name, decode) }))
}

// Puts the text together from its parts, and fills in what it defines.
async function whole(folder: Folder, byName: Map<string, string>, name: string, depth = 0, defined = new Map<string, string>()): Promise<string> {
  const here = placeOf(name), lines: string[] = []
  for (let line of comments(await (await folder.read(name)).text()).split('\n')) {
    const define = /^\s*#define\s+(\$\w+)\s+(\S+)/.exec(line), include = /^\s*#include\s+"([^"]+)"/.exec(line)
    if (define) { defined.set(define[1], define[2]); continue }
    if (line.includes('$')) for (const [k, v] of [...defined].sort((a, b) => b[0].length - a[0].length)) line = line.replaceAll(k, v)
    if (!include) { lines.push(line); continue }
    const file = byName.get(plain(here + include[1]).toLowerCase())
    if (!file) throw new Error(`${name} needs ${include[1]}, which is not in the folder`)
    if (depth > 8) throw new Error(`${name} includes itself`)
    lines.push(await whole(folder, byName, file, depth + 1, defined))
  }
  return lines.join('\n')
}

// The regions, each with all that the headers around it set.
export function regionsOf(text: string): { control: Codes; regions: { codes: Codes; path: string }[] } {
  const order = ['global', 'master', 'group', 'region'], levels: Codes[] = order.map(() => new Map())
  const control: Codes = new Map(), regions: { codes: Codes; path: string }[] = []
  let into: Codes = new Map()
  const close = () => { if (into === levels[3]) regions.push({ codes: new Map(levels.flatMap(l => [...l])), path: control.get('default_path') ?? '' }) }
  for (const line of text.split('\n')) for (const piece of line.split(/(?=<\w+>)/)) {
    const header = /^<(\w+)>/.exec(piece)
    if (header) {
      close()
      const level = order.indexOf(header[1])
      if (level >= 0) { for (let i = level; i < 4; ++i) levels[i] = new Map(); into = levels[level] }
      else into = header[1] === 'control' ? control : new Map()
    }
    for (const [, code, value] of piece.slice(header?.[0].length ?? 0).matchAll(/([\w$]+)=(.*?)(?=\s+[\w$]+=|\s*$)/g)) into.set(code.toLowerCase(), value.trim())
  }
  close()
  return { control, regions }
}

type Used = { codes: Codes; path: string }
const placeOf = (name: string) => (name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '')
const pathOf = (name: string, r: Used) => plain(placeOf(name) + r.path + (r.codes.get('sample') ?? ''))
const plays = ({ codes }: Used) => !!codes.get('sample') && !codes.get('sample')!.startsWith('*') && codes.get('end') !== '-1'

// The recordings that an SFZ file asks for, before any of them is read.
export async function recordingsOf(folder: Folder, name: string): Promise<string[]> {
  const { regions } = regionsOf(await whole(folder, new Map(folder.names.map(n => [n.toLowerCase(), n])), name))
  return [...new Set(regions.filter(plays).map(r => pathOf(name, r)))]
}

function keyOf(text: string | undefined): number | undefined {
  if (text === undefined) return
  const m = /^([a-g])([#b♯♭]?)(-?\d+)$/i.exec(text)
  if (!m) return Number.isFinite(Number(text)) ? Math.round(Number(text)) : undefined
  return { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase()]! + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0) + 12 * (Number(m[3]) + 1)
}

async function make(folder: Folder, byName: Map<string, string>, name: string, decode?: Decode): Promise<Made> {
  const { control, regions } = regionsOf(await whole(folder, byName, name))
  if (!regions.length) throw new Error(`${name} has no regions`)
  const left = new Set<string>(), missing = new Set<string>(), broken = new Set<string>()
  const files = new Map<string, { file: Blob; facts: Facts }>(), wanted = new Map<string, string>()
  for (const r of regions) {
    const sample = r.codes.get('sample')
    if (!sample || sample.startsWith('*')) { left.add(sample ? `the built-in sound ${sample}` : 'regions without a recording'); continue }
    if (r.codes.get('end') === '-1') continue
    const path = pathOf(name, r), file = byName.get(path.toLowerCase())
    if (file) wanted.set(path, file); else missing.add(path)
  }
  await each(wanted, async ([path, file]) => {
    try {
      let sound = await folder.read(file)
      if (!/\.wav$/i.test(file)) { if (!decode) throw new Error(`${file} is not a WAV file`); sound = await decode(sound, file) }
      files.set(path, { file: sound, facts: await facts(sound, file) })
    } catch (e) { broken.add((e as Error).message) }
  })
  if (!files.size) throw new Error(`${name}: none of its recordings can be read. ${[...broken][0] ?? `"${[...missing][0]}" is missing`}`)

  const all = [control, ...regions.map(r => r.codes)]
  for (const codes of all) for (const code of codes.keys()) if (!known.test(code) && !silent.test(code)) left.add(code)
  const shift = Number(control.get('note_offset') ?? 0) + 12 * Number(control.get('octave_offset') ?? 0)
  const cutters = new Set(regions.map(r => r.codes.get('off_by')).filter(x => x !== undefined))
  // A control that picks between layers, unless it only has to be at its resting place.
  const ranges = new Map<string, Set<string>>()
  for (const { codes } of regions) for (const [k, v] of codes) { const m = /^(?:lo|hi|xf(?:in|out)_(?:lo|hi))(cc\d+)$/.exec(k); if (m) ranges.set(m[1], (ranges.get(m[1]) ?? new Set()).add(`${k}${v}`)) }
  const dynamics = [...ranges].filter(([c, r]) => c !== 'cc64' && r.size > 1).sort((a, b) => b[1].size - a[1].size)[0]?.[0]
  const rolls = new Map<string, number[]>()  // the starts of the ranges of chance, for each key and velocity
  const spot = (codes: Codes) => ['key', 'lokey', 'hikey', 'lovel', 'hivel', 'sw_last', 'trigger'].map(k => codes.get(k)).join()
  for (const { codes } of regions) if (codes.has('lorand') || codes.has('hirand')) { const k = spot(codes), list = rolls.get(k) ?? [], at = Number(codes.get('lorand') ?? 0); if (!list.includes(at)) rolls.set(k, [...list, at].sort((a, b) => a - b)) }

  const used = new Map<string, string>(), sounds: Made['sounds'] = new Map(), out: Region[] = []
  let first: number | undefined
  for (const r of regions) {
    const { codes } = r, found = codes.has('sample') && codes.get('end') !== '-1' ? files.get(pathOf(name, r)) : undefined
    if (!found) continue
    const text = (...names: string[]) => names.map(n => codes.get(n)).find(x => x !== undefined)
    const num = (name: string, other = 0) => { const x = Number(codes.get(name) ?? NaN); return Number.isFinite(x) ? x : other }
    // A region for a control at a place where it doesn't rest would never be heard.
    if ([...ranges.keys()].some(c => c !== dynamics && (num(`lo${c}`) > Number(control.get(`set_${c}`) ?? 0) || num(`hi${c}`, 127) < Number(control.get(`set_${c}`) ?? 0)))) { left.add(`regions for other places of ${[...ranges.keys()].filter(c => c !== dynamics).join(', ')}`); continue }

    const key = keyOf(text('key')), low = (keyOf(text('lokey')) ?? key ?? 0) + shift, high = (keyOf(text('hikey')) ?? key ?? 127) + shift
    const pedal = codes.has('on_locc64') || codes.has('on_hicc64') ? (num('on_locc64') >= 64 ? 'pedal_down' : 'pedal_up') : undefined
    if (!pedal && (high < 0 || low > 127 || high < low)) continue
    const centre = text('pitch_keycenter'), root = (centre === 'sample' ? found.facts.root : keyOf(centre)) ?? key ?? (centre === undefined ? found.facts.root : undefined) ?? 60
    const zone: Region['zone'] = { file: soundName(pathOf(name, r), used), root: round(root + shift, 6) }, group: Obj = {}
    sounds.set(String(zone.file), async () => found.file)
    if (low > 0 || high < 127) zone.keys = [Math.max(0, low), Math.min(127, high)]

    // Fades reach from the first end of their range to the second.
    const fades = (kind: string, bottom: number, top: number) => {
      const a = num(`xfin_lo${kind}`, -1), b = num(`xfin_hi${kind}`, -1), c = num(`xfout_lo${kind}`, 127), d = num(`xfout_hi${kind}`, 127)
      return { low: b > 0 ? Math.max(bottom, a) : bottom, high: c < 127 || d < 127 ? Math.min(top, d) : top, into: b > a && b > 0 ? b - Math.max(0, a) : 0, out: d > c ? d - c : 0 }
    }
    const layer = dynamics && [...codes.keys()].some(k => k.endsWith(dynamics)) ? dynamics : undefined
    const v = layer ? fades(layer, num(`lo${layer}`), num(`hi${layer}`, 127)) : fades('vel', num('lovel'), num('hivel', 127)), span = velocities(v.low, v.high)
    if (span[0] >= span[1]) continue
    if (layer) group.dynamics = layer
    if (span[0] > 0 || span[1] < 1) zone.velocities = span
    if (v.into || v.out) zone.velocity_fades = [round(v.into / 127), round(v.out / 127)]
    if (codes.has('xfin_hikey') || codes.has('xfout_lokey')) {
      const at = (name: string, other: number) => keyOf(codes.get(name)) ?? other
      zone.key_fades = [codes.has('xfin_hikey') ? Math.max(0, at('xfin_hikey', 0) - at('xfin_lokey', 0)) : 0, codes.has('xfout_lokey') ? Math.max(0, at('xfout_hikey', 127) - at('xfout_lokey', 127)) : 0]
    }

    const tune = num('transpose') + (num('tune') + num('pitch')) / 100
    if (tune) zone.tune = round(tune)
    const amplitude = num('amplitude', 100), level = num('volume') + num('global_volume') + num('master_volume') + num('group_volume') + (amplitude > 0 ? 20 * Math.log10(amplitude / 100) : -120)
    if (level) zone.level_db = round(Math.max(-120, Math.min(48, level)))
    if (num('pan')) zone.pan = round(Math.max(-1, Math.min(1, num('pan') / 100)))
    if (num('offset') > 0 && num('offset') < found.facts.frames) zone.start = num('offset')
    if (num('end') > 0 && num('end') + 1 < found.facts.frames && num('end') >= num('offset')) zone.end = num('end') + 1
    if (codes.get('direction') === 'reverse') zone.reverse = true
    const mode = text('loop_mode', 'loopmode') ?? (found.facts.loop ? 'loop_continuous' : 'no_loop')
    if (mode === 'one_shot') group.one_shot = true
    if (mode.startsWith('loop_')) {
      const from = Number(text('loop_start', 'loopstart') ?? found.facts.loop?.from ?? 0), last = text('loop_end', 'loopend'), to = Math.min(found.facts.frames, last === undefined ? found.facts.loop?.to ?? found.facts.frames : Number(last) + 1)
      const fade = Math.round(Number(text('loop_crossfade', 'loopcrossfade') ?? 0) * found.facts.rate)
      if (to - from >= 2) zone.loop = { from, to, ...(fade > 0 ? { crossfade: fade } : {}), ...(text('loop_type', 'looptype') === 'alternate' || found.facts.loop?.alternate ? { alternate: true } : {}), ...(mode === 'loop_sustain' ? { until_release: true } : {}) }
    }

    const trigger = pedal ?? { attack: 'press', release: 'release', release_key: 'release', first: 'first', legato: 'legato' }[text('trigger') ?? 'attack'] ?? 'press'
    if (trigger !== 'press') group.play_on = trigger
    const chance = rolls.get(spot(codes))
    if (chance && (codes.has('lorand') || codes.has('hirand'))) { if (chance.length > 1) { zone.round = chance.indexOf(num('lorand')) + 1; group.rounds = 'random' } }
    else if (num('seq_length', 1) > 1) zone.round = num('seq_position', 1)
    const cut = codes.get('off_by') ?? (cutters.has(codes.get('group') ?? '') ? codes.get('group') : undefined)
    if (cut !== undefined && cut !== '0') group.choke = cut
    const most = num('polyphony', num('note_polyphony'))
    if (most > 0) group.voices = Math.min(256, most)
    const change = keyOf(codes.get('sw_last'))
    if (change !== undefined) { group.switch = change + shift; first ??= keyOf(codes.get('sw_default') ?? control.get('sw_default')) }

    const set = (name: string, value: number, low: number, high: number, other: number) => { const x = round(Math.max(low, Math.min(high, value))); if (x !== other) group[name] = x }
    set('velocity_amount', num('amp_veltrack', 100) / 100, 0, 1, 1)
    set('key_tracking', num('pitch_keytrack', 100) / 100, 0, 2, 1)
    set('attack_s', num('ampeg_attack', 0.001), 0.001, 60, 0.001)
    set('hold_s', num('ampeg_hold'), 0, 60, 0)
    if (codes.has('ampeg_decay')) set('decay_s', num('ampeg_decay'), 0.001, 60, 0.5)
    set('sustain', num('ampeg_sustain', 100) / 100, 0, 1, 1)
    set('release_s', num('ampeg_release', 0.02), 0.02, 60, 0.2)
    if (trigger === 'release') set('held_decay_db', num('rt_decay'), 0, 60, 0)
    if (codes.has('cutoff')) {
      const type = text('fil_type') ?? 'lpf_2p', filter = type.startsWith('hpf') ? 'highpass' : type.startsWith('bpf') ? 'bandpass' : type.startsWith('brf') ? 'notch' : 'lowpass'
      group.filter = filter
      if (/_[468]p/.test(type)) group.slope = 24
      set('cutoff_hz', num('cutoff'), 20, 20000, 20000)
      set('resonance', 1 - 1 / (1.414 * 10 ** (num('resonance') / 20)), 0, 0.98, 0)
      set('filter_velocity', num('fil_veltrack') / 1200, -10, 10, 0)
      set('filter_tracking', num('fil_keytrack') / 100, 0, 2, 0)
      if (num('fileg_depth')) {
        set('filter_octaves', num('fileg_depth') / 1200, -10, 10, 0)
        set('filter_attack_s', num('fileg_attack'), 0, 60, 0.005); set('filter_decay_s', num('fileg_decay', 0.001), 0.001, 60, 0.5)
        set('filter_sustain', num('fileg_sustain', 100) / 100, 0, 1, 0); set('filter_release_s', num('fileg_release', 0.001), 0.001, 60, 0.3)
      }
    }
    const move = (setting: string, value: number, modulators: Obj[]) => { if (modulators.length || value) group[setting] = { value, modulators } }
    const lfo = (kind: string, unit: number): Obj[] => num(`${kind}_depth`) && num(`${kind}_freq`)
      ? [{ id: 'vibrato', type: 'lfo', every_note: true, rate_hz: round(num(`${kind}_freq`)), depth: round(num(`${kind}_depth`) / unit), ...(num(`${kind}_fade`) + num(`${kind}_delay`) ? { fade_in_s: round(num(`${kind}_fade`) + num(`${kind}_delay`)) } : {}) }] : []
    const by = (type: string, depth: number, more: Obj = {}): Obj[] => (depth ? [{ type, depth: round(depth), ...more }] : [])
    const { value: bend, modulators: slides } = slide(num('pitcheg_depth') / 100, num('pitcheg_attack'), num('pitcheg_decay'), num('pitcheg_sustain', 100) / 100)
    move('pitch', bend, [...slides, ...lfo('pitchlfo', 100), ...by('random', num('pitch_random') / 200), ...by('velocity', num('pitch_veltrack') / 100)])
    const keyed = by('key', num('amp_keytrack') * 12, { centre: (keyOf(codes.get('amp_keycenter')) ?? 60) + shift })
    move('level_db', 0, [...lfo('amplfo', 1), ...by('random', num('amp_random') / 2), ...keyed])

    const label = text('sw_label', 'group_label', 'region_label', 'master_label'), folderName = pathOf(name, r).split('/').at(-2)
    out.push({ ...(label && !/^gr(ou)?p?[ _-]?\d+$/i.test(label) ? { label } : {}), ...(folderName ? { folder: folderName } : {}), group, zone })
  }
  if (!out.length) throw new Error(`${name}: no key plays any of its regions`)
  const groups = groupsOf(out)
  return {
    source: { type: 'sampler', ...(first !== undefined ? { switch: first + shift } : {}), groups }, sounds,
    remarks: [...(missing.size ? [`${missing.size} recordings are missing, such as ${[...missing][0]}`] : []), ...(broken.size ? [`${broken.size} recordings can't be read: ${[...broken][0]}`] : []), ...(left.size ? [`left out: ${[...left].join(', ')}`] : [])],
  }
}
