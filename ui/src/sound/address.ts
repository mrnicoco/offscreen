// Finds what an address of the project points at, such as "boom/body/compressor/threshold_db/wobble/depth".
import type { Parameter, Project } from '../core/types.ts'
import { idOf, isObj, join, objects, type Catalogue, type Json, type Obj, type Spec, type Specs } from './types.ts'

export type Kind = 'layer' | 'source' | 'oscillator' | 'effect' | 'band' | 'send' | 'modulator' | 'plugin' | 'group' | 'zone' | 'setting'
export type Step = { at: string; kind: Kind; name: string }
export type Found = Step & {
  value: Json | undefined  // undefined for a setting that the project leaves out
  spec?: Spec              // of a setting
  layer: string            // the layer that holds it
  trail: Step[]            // from the outside in, itself included
}

// What an address can lead to from here: named items first, then settings, as the engine does.
type Here = { kind: Kind | 'project'; value: Obj; specs: Specs; moves?: Spec; places?: boolean }

const titles: { [name: string]: string } = {
  level_db: 'Level', pan: 'Position', azimuth_deg: 'Direction', elevation_deg: 'Height', distance_m: 'Distance', width_deg: 'Width', hz: 'Frequency', cutoff_hz: 'Cutoff', threshold_db: 'Threshold', knee_db: 'Knee', makeup_db: 'Make-up',
  input_db: 'Input', output_db: 'Output', ceiling_db: 'Ceiling', drive_db: 'Drive', gain_db: 'Gain', q: 'Sharpness', fm: 'FM', detune_cents: 'Detune',
  dark_hz: 'Darkness', thin_hz: 'Thinness', cross: 'Ping-pong', damping_hz: 'Damping', floor_db: 'Silent at', full_db: 'Full at',
  offset_s: 'Start at', filter_octaves: 'Filter amount', fade_in_s: 'Fades in', smooth_ms: 'Smoothness', floor: 'Lowest at', full: 'Highest at', signal: 'Film', eq: 'Equaliser', lfo: 'LFO', envelope: 'Envelope', follow: 'Follower', file: 'Recording',
  velocity_amount: 'Velocity', release_s: 'Release', start_s: 'Starts in', held_decay_db: 'Fades if held', filter_velocity: 'Filter velocity', legato_fade_s: 'Legato fade', legato_skip_s: 'Legato skip', grain_ms: 'Grain', scatter_ms: 'Scatter',
}
// "attack_ms" is "Attack". Ids written by hand, such as "room-for-drums", become "Room for drums".
export function title(name: string): string {
  if (Object.hasOwn(titles, name)) return titles[name]
  const words = name.replace(/_(db|hz|s|ms|cents)$/, '').replace(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const plain = (item: Obj, kind: Kind) => {
  if (typeof item.name === 'string' && item.name) return item.name
  if (kind === 'send') return title(String(item.to ?? '').split('/').at(-1)!)
  return title(idOf(item))
}

export const standardOscillators: Obj[] = [{ id: 'main', wave: 'saw' }]

const none: Obj = {}  // always the same object, so that nothing seems to change
export const parametersOf = (catalogue: Catalogue, plugin: Obj): Parameter[] => catalogue.parameters?.[String(plugin.plugin).toUpperCase()] ?? []
const parameterOf = (catalogue: Catalogue, plugin: Obj, id: string) => parametersOf(catalogue, plugin).find(p => p.id === id)
const specs = new WeakMap<Parameter, Spec>()
function parameterSpec(p: Parameter): Spec {
  let spec = specs.get(p)
  if (!spec) {
    const reads = p.reads?.map(r => (p.unit && /^[-−+\d.,\s]+$/.test(r) ? `${r.trim()} ${p.unit}` : r))
    specs.set(p, spec = { ...pluginSpec, initial: p.initial, ...(reads && reads.length > 1 ? { reads } : {}), ...(p.steps ? { steps: p.steps } : {}) })
  }
  return spec
}
const pluginSpec: Spec = { initial: 0, low: 0, high: 1, unit: '' }

const specsOf = (catalogue: Catalogue, kind: Kind, item: Obj, moves?: Spec): Specs => {
  const type = String(item.type ?? '')
  if (kind === 'layer') return catalogue.layer
  if (kind === 'source') return catalogue.sources[type] ?? {}
  if (kind === 'effect') return catalogue.effects[type] ?? {}
  if (kind === 'oscillator') return catalogue.oscillator
  if (kind === 'band') return catalogue.equaliser_band
  if (kind === 'send') return catalogue.send
  if (kind === 'group') return catalogue.sampler_group ?? {}
  if (kind === 'plugin' || kind === 'zone') return {}
  let own = catalogue.modulators[type] ?? {}
  if (type === 'signal') own = { ...own, floor: { ...own.floor, low: 0, high: 1 }, full: { ...own.full, low: 0, high: 1 } }  // what is measured goes from 0 to 1
  if (!moves || !own.depth) return own
  const span = moves.high - moves.low  // a depth is in the unit of what it moves
  return { ...own, depth: { initial: own.depth.initial, low: -span, high: span, unit: moves.unit, depth: true } }
}

function* itemsOf(here: Here): Generator<[Kind, Obj]> {
  const v = here.value
  if (here.kind === 'project') for (const t of objects(v.tracks)) yield ['layer', t]
  if (here.kind === 'layer') {
    for (const c of objects(v.children)) yield ['layer', c]
    for (const i of objects(v.inserts)) yield ['effect', i]
    for (const s of objects(v.sends)) yield ['send', s]
  }
  if (here.kind === 'source' && v.type === 'synth') for (const o of v.oscillators === undefined ? standardOscillators : objects(v.oscillators)) yield ['oscillator', o]
  if (here.kind === 'source' && v.type === 'plugin') for (const p of objects(v.plugins)) yield ['plugin', p]
  if (here.kind === 'source' && v.type === 'sampler') for (const g of objects(v.groups)) yield ['group', g]
  if (here.kind === 'group') for (const z of objects(v.zones)) yield ['zone', z]
  if (here.kind === 'effect') for (const b of objects(v.bands)) yield ['band', b]
  if (here.kind === 'setting') for (const m of objects(v.modulators)) yield ['modulator', m]
}

// Tracks, groups and buses have a place around the listener, and layers inside a track don't.
export const holdsTracks = (layer: Obj) => layer.kind === 'group' && !layer.source && !layer.clips

export function resolve(root: Project | Obj, catalogue: Catalogue, address: string): Found | undefined {
  const project = root as Obj
  let here: Here = { kind: 'project', value: project, specs: {}, places: true }
  let at = '', layer = ''
  const trail: Step[] = []
  let found: Found | undefined
  const parts = address.split('/')
  for (let i = 0; i < parts.length; ++i) {
    let part = parts[i]
    let kind: Kind | undefined, value: Json | undefined, name = '', spec: Spec | undefined
    for (const [k, item] of itemsOf(here)) if (idOf(item) === part) { kind = k, value = item, name = plain(item, k); break }
    if (!kind && here.kind === 'plugin' && part === 'parameters') {  // the shared settings of a plugin go by their number
      const number = parts[++i], all = here.value.parameters
      if (number === undefined) return undefined
      const known = parameterOf(catalogue, here.value, number)
      part = `parameters/${number}`, kind = 'setting', name = known?.name || `Setting ${number}`, spec = known ? parameterSpec(known) : pluginSpec
      value = isObj(all) ? all[number] : undefined
    }
    if (!kind) {
      if (here.kind === 'project' && part === 'master') kind = 'layer', value = here.value.master ?? none, name = 'Master'
      else if (here.kind === 'layer' && part === 'source' && isObj(here.value.source)) kind = 'source', value = here.value.source, name = title(String(here.value.source.type))
      else if (Object.hasOwn(here.specs, part)) kind = 'setting', value = here.value[part], name = title(part), spec = here.specs[part]
      else if (here.kind === 'layer' && here.places !== undefined && catalogue.place && Object.hasOwn(catalogue.place, part)) kind = 'setting', value = here.value[part], name = title(part), spec = catalogue.place[part]
      else return undefined
    }
    at = join(at, part)
    if (kind === 'layer') layer = at
    const step: Step = { at, kind, name }
    trail.push(step)
    found = { ...step, value, spec, layer, trail }
    const inside: Obj = isObj(value) ? value : {}
    here = { kind, value: inside, specs: kind === 'setting' ? {} : specsOf(catalogue, kind, inside, here.moves), moves: kind === 'setting' ? spec : undefined, ...(kind === 'layer' && here.places && at !== 'master' ? { places: holdsTracks(inside) } : {}) }
  }
  return found
}

// The settings of a source, an effect, a modulator and so on, in the order of the catalogue.
export function settingsOf(catalogue: Catalogue, found: Found, moves?: Spec): { name: string; at: string; spec: Spec }[] {
  if (found.kind === 'setting' || !isObj(found.value)) return []
  return Object.entries(specsOf(catalogue, found.kind, found.value, moves)).map(([name, spec]) => ({ name, at: join(found.at, name), spec }))
}

// The settings that a setting hangs from, from the outside in: the knob, then the depth of its LFO, then the rate of the LFO on that.
export const chain = (found: Found): string[] => found.trail.filter(s => s.kind === 'setting').map(s => s.at)

export type LayerRow = { at: string; layer: Obj; depth: number }
export function layers(project: Obj): LayerRow[] {
  const out: LayerRow[] = []
  const walk = (list: Obj[], at: string, depth: number) => {
    for (const layer of list) { const a = join(at, idOf(layer)); out.push({ at: a, layer, depth }); walk(objects(layer.children), a, depth + 1) }
  }
  walk(objects(project.tracks), '', 0)
  return out
}
export const layerName = (layer: Obj) => plain(layer, 'layer')
