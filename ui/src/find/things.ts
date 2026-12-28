// Everything that can be found, set or done by name. The project becomes a list of things, and words pick from it.
import { format, parse, tidy } from '../controls/scale.ts'
import type { Catalogue, Obj, Op, Project, Spec } from '../core/types.ts'
import { type Found, layerName, layers, resolve, settingsOf, title } from '../sound/address.ts'
import { addEffect, addMovement, flip, movements } from '../sound/edits.ts'
import { baseOf } from '../sound/evaluate.ts'
import { idOf, isObj, objects } from '../sound/types.ts'

// What a thing does is a description, so that this file needs no studio.
export type Deed =
  | { do: 'edit'; label: string; ops: Op[]; then?: Target }
  | { do: 'show'; at: Target }
  | { do: 'automate'; at: string }
  | { do: 'seek'; seconds: number }
  | { do: 'pattern'; id: string }
  | { do: 'call'; name: string }
export type Target = { layer: string; setting: string | null }
export type Thing = { name: string; where: string; value?: string; moves?: boolean; deed: Deed; words: string; weight: number }
export type Call = { name: string; hint?: string; words?: string }  // something that the studio itself can do

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const split = (s: string) => plain(s).split(/[^a-z0-9.]+/).filter(Boolean)
const filler = new Set(['the', 'of', 'in', 'on', 'to', 'a', 'an', 'with', 'by', 'at', 'for', 'is', 'and'])

// Other words that people use for a setting.
const also: Record<string, string> = {
  level_db: 'volume loudness gain fader', pan: 'pan left right balance', cutoff_hz: 'filter brightness tone', hz: 'pitch tuning', decay_s: 'length tail', gain_db: 'volume', wet: 'amount', mix: 'wet dry amount', azimuth_deg: 'azimuth angle around left right behind surround spatial', elevation_deg: 'elevation above below up', distance_m: 'far near close', width_deg: 'spread',
  threshold_db: 'squash', attack_ms: 'fast slow', release_ms: 'fast slow', drive_db: 'distortion', equaliser: 'eq', compressor: 'dynamics', reverb: 'room space hall', delay: 'echo', saturation: 'distortion warm',
}

type Place = { found: Found; name: string; spec: Spec; key: string; where: string; layer: string }
export function places(project: Project, catalogue: Catalogue): Place[] {
  const out: Place[] = [], root = project as unknown as Obj
  const add = (at: string, where: string[]) => {
    const found = resolve(project, catalogue, at)
    if (!found) return
    const around = found.kind === 'layer' ? Object.keys(catalogue.place ?? {}).map(name => ({ name, at: `${at}/${name}` })) : []
    for (const s of [...settingsOf(catalogue, found), ...around]) {
      const setting = resolve(project, catalogue, s.at)
      if (!setting) continue  // a layer inside a track has no place
      out.push({ found: setting, name: title(s.name), key: s.name, spec: setting.spec!, where: where.join(', '), layer: setting.layer })
      if (isObj(setting.value)) for (const m of objects(setting.value.modulators)) add(`${s.at}/${idOf(m)}`, [...where, title(s.name), title(idOf(m))])
    }
  }
  const layer = (at: string, l: Obj, name: string) => {
    add(at, [name])
    if (isObj(l.source)) {
      const source = title(String(l.source.type))
      add(`${at}/source`, [name, source])
      for (const o of objects(l.source.oscillators)) add(`${at}/source/${idOf(o)}`, [name, source, title(idOf(o))])
    }
    for (const i of objects(l.inserts)) { add(`${at}/${idOf(i)}`, [name, title(idOf(i))]); for (const b of objects(i.bands)) add(`${at}/${idOf(i)}/${idOf(b)}`, [name, title(idOf(i)), title(idOf(b))]) }
    for (const s of objects(l.sends)) add(`${at}/${idOf(s)}`, [name, `Send to ${title(String(s.to).split('/').at(-1)!)}`])
  }
  const names = new Map<string, string>()
  for (const r of layers(root)) {
    const parent = r.at.includes('/') ? names.get(r.at.slice(0, r.at.lastIndexOf('/'))) : undefined
    names.set(r.at, layerName(r.layer))
    layer(r.at, r.layer, parent ? `${layerName(r.layer)} of ${parent}` : layerName(r.layer))
  }
  if (isObj(root.master)) layer('master', root.master, 'Master'); else add('master', ['Master'])
  return out
}

const isMoving = (v: unknown) => isObj(v as Obj) && (objects((v as Obj).modulators).length > 0 || ((v as Obj).curve as unknown[] | undefined ?? []).length > 0)
const settingThing = (p: Place): Thing => ({
  name: p.name, where: p.where, value: format(p.spec, baseOf(p.found.value, p.spec)), moves: isMoving(p.found.value), words: `${also[p.key] ?? ''}`, weight: 0,
  deed: { do: 'show', at: { layer: p.layer, setting: p.found.at } },
})

function theRest(project: Project, catalogue: Catalogue, calls: Call[]): Thing[] {
  const out: Thing[] = [], root = project as unknown as Obj
  for (const c of calls) out.push({ name: c.name, where: c.hint ?? '', words: c.words ?? '', weight: 1, deed: { do: 'call', name: c.name } })
  const effects = Object.keys(catalogue.effects)
  for (const r of [...layers(root), { at: 'master', layer: (root.master ?? {}) as Obj }]) {
    const name = r.at === 'master' ? 'Master' : layerName(r.layer), at = { layer: r.at, setting: null }, holds = r.at.split('/').slice(0, -1).map(title).join(', ')
    out.push({ name, where: r.at === 'master' ? 'the sum of everything' : { group: 'Group', bus: 'Bus', track: 'Track' }[String(r.layer.kind)] ?? (holds ? `Layer of ${holds}` : 'Track'), words: 'open', weight: 2, deed: { do: 'show', at } })
    if (r.at !== 'master') for (const [what, on, off] of [['mute', 'Mute', 'Unmute'], ['solo', 'Hear only', 'End solo of']] as const) {
      const is = !!r.layer[what]
      out.push({ name: `${is ? off : on} ${name}`, where: holds, words: what, weight: 0.6, deed: { do: 'edit', label: `${is ? off : on} ${name}`, ops: [flip(r.at, what, !is)] } })
    }
    for (const type of effects) {
      const { ops, at: made } = addEffect(root, catalogue, r.at, type)
      out.push({ name: `Add ${title(type).toLowerCase()} to ${name}`, where: holds, words: also[type] ?? '', weight: -0.5, deed: { do: 'edit', label: `${title(type)} on ${name}`, ops, then: { layer: r.at, setting: null } } })
      void made
    }
  }
  for (const m of project.markers ?? []) out.push({ name: m.name || title(m.id), where: m.kind === 'cue' ? 'Cue in the film' : 'Scene of the film', words: 'go to scene cue marker', weight: 1.5, deed: { do: 'seek', seconds: m.at_seconds } })
  for (const p of project.patterns ?? []) out.push({ name: p.name || title(p.id), where: 'Pattern', words: 'open pattern notes', weight: 1.2, deed: { do: 'pattern', id: p.id } })
  for (const c of project.comments ?? []) if (!c.done) out.push({ name: c.text, where: 'Comment', words: 'comment', weight: 0.4, deed: { do: 'seek', seconds: c.at_seconds } })
  return out
}

export type Index = { project: Project; catalogue: Catalogue; places: Place[]; settings: Thing[]; rest: Thing[]; split: Map<Thing, [string[], string[]]> }
export function index(project: Project, catalogue: Catalogue, calls: Call[]): Index {
  const p = places(project, catalogue)
  return { project, catalogue, places: p, settings: p.map(settingThing), rest: theRest(project, catalogue, calls), split: new Map() }
}

// How well some words fit a thing, or 0. Every word has to begin a word of the thing.
function fit(i: Index, t: Thing, words: string[]): number {
  let known = i.split.get(t)
  if (!known) i.split.set(t, known = [split(t.name), [...split(t.where), ...split(t.words)]])
  let sum = 0
  for (const w of words) {
    const score = known[0].includes(w) ? 4 : known[0].some(n => n.startsWith(w)) ? 3 : known[1].includes(w) ? 2 : known[1].some(n => n.startsWith(w)) ? 1.4 : 0
    if (!score) return 0
    sum += score
  }
  return sum / words.length + t.weight * 0.5 + words.length / (known[0].length + 4) - known[1].length * 0.01
}
const best = (i: Index, list: Thing[], words: string[]) =>
  list.map(t => ({ t, s: fit(i, t, words) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)

// "body threshold -30", "tail cutoff 2 kHz", "music volume to -6 dB"
const withValue = /^(.*?\S)\s*(?:=|\s)\s*([-−+]?\d*[.,]?\d+\s*(?:k?hz|db|k|ms|s|%|°|st|x|:1)?)$/i

export function search(i: Index, query: string, limit = 60): Thing[] {
  const q = query.trim(), words = split(q).filter(w => !filler.has(w))
  if (!q) return [...i.rest.filter(t => t.deed.do === 'call').slice(0, 7), ...i.settings.filter(t => t.moves)].slice(0, limit)
  const out: { t: Thing; s: number }[] = []
  // A time: "0:12" or "1:02.5".
  const time = /^(\d+):(\d+(?:[.,]\d+)?)$/.exec(q)
  if (time) { const s = Number(time[1]) * 60 + Number(time[2]!.replace(',', '.')); if (s <= i.project.length_seconds) return [{ name: `Go to ${q}`, where: 'in the film', words: '', weight: 0, deed: { do: 'seek', seconds: s } }] }

  const valued = withValue.exec(q)
  if (valued) {
    const names = split(valued[1]!).filter(w => !filler.has(w))
    if (names.length && names.every(n => 'tempo bpm'.split(' ').some(w => w.startsWith(n)))) {
      const bpm = Number(valued[2]!.replace(/[^\d.,]/g, '').replace(',', '.'))
      if (bpm >= 20 && bpm <= 400) out.push({ s: 99, t: { name: `Tempo ${bpm} bpm`, where: 'of the score', words: '', weight: 0, deed: { do: 'edit', label: `Tempo ${bpm} bpm`, ops: [{ op: 'set', at: 'tempo', value: [{ beat: 0, bpm }, ...(i.project.tempo ?? []).slice(1) as unknown as Obj[]] }] } } })
    }
    if (names.length) for (const { t, s } of best(i, i.settings, names)) {
      const p = i.places[i.settings.indexOf(t)]!, value = parse(p.spec, valued[2]!)
      if (value === undefined) continue
      const shown = format(p.spec, value)
      out.push({ s: s + 1, t: { ...t, value: `set to ${shown}`, deed: { do: 'edit', label: `${p.where}: ${p.name} ${shown}`, ops: [{ op: 'set', at: p.found.at, value: tidy(value) }], then: { layer: p.layer, setting: p.found.at } } } })
    }
  }
  // "lfo on glass cutoff", "automate tail level"
  const verb = words.find(w => w.length > 2 && ['lfo', 'envelope', 'random', 'automate', 'automation'].some(v => v.startsWith(w))), others = words.filter(w => w !== verb && w !== 'add')
  if (verb && others.length) for (const { t, s } of best(i, i.settings, others).slice(0, 25)) {
    const p = i.places[i.settings.indexOf(t)]!
    if ('automation'.startsWith(verb) || verb === 'automate') { out.push({ s: s + 0.5, t: { ...t, name: `Automate ${t.name.toLowerCase()}`, deed: { do: 'automate', at: p.found.at } } }); continue }
    const m = movements.find(m => m.name.toLowerCase().startsWith(verb))
    if (!m) continue
    const { ops, at } = addMovement(p.found, m.type)
    out.push({ s: s + 0.5, t: { ...t, name: `${m.name} on ${t.name.toLowerCase()}`, deed: { do: 'edit', label: `${m.name} on ${p.where}: ${p.name}`, ops, then: { layer: p.layer, setting: p.found.at } } } })
    void at
  }
  if (words.length) out.push(...best(i, i.rest, words), ...best(i, i.settings, words))
  const seen = new Set<string>()
  return out.sort((a, b) => b.s - a.s).map(x => x.t).filter(t => { const key = JSON.stringify(t.deed); return !seen.has(key) && seen.add(key) }).slice(0, limit)
}
