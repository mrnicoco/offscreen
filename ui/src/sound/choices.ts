// The settings that are a choice or a switch instead of a number. What can be chosen comes from the catalogue. The names
// that a person reads are written here, with what the catalogue can't list: whole numbers and the addresses of other layers.
import { type Kind, title } from './address.ts'
import type { Options } from '../core/types.ts'
import { objects, type Catalogue, type Obj } from './types.ts'

export type Choice = { name: string; title: string } & (
  | { kind: 'choice'; initial: string | number; options: { value: string | number; title: string }[] }
  | { kind: 'switch'; hint?: string }
  | { kind: 'count'; initial: number; low: number; high: number }
  | { kind: 'layer'; none?: string }  // the address of another layer
  | { kind: 'signal' }  // something that was measured in the film
)
const from = (...names: (string | number)[]) => names.map(value => ({ value, title: title(String(value)) }))
const waves = from('sine', 'triangle', 'saw', 'square')
const variation: Choice = { kind: 'count', name: 'seed', title: 'Variation', initial: 1, low: 1, high: 9999 }

const sources: { [type: string]: Choice[] } = {
  tone: [{ kind: 'choice', name: 'wave', title: 'Wave', initial: 'sine', options: waves }],
  noise: [{ kind: 'choice', name: 'colour', title: 'Colour', initial: 'white', options: from('white', 'pink') }, variation],
  synth: [{ kind: 'count', name: 'unison', title: 'Voices', initial: 1, low: 1, high: 9 }, variation],
  plugin: [{ kind: 'count', name: 'tail_s', title: 'Seconds after the last note', initial: 4, low: 0, high: 60 }, { kind: 'count', name: 'bend_range', title: 'Bend range', initial: 2, low: 1, high: 96 }],
  file: [{ kind: 'switch', name: 'loop', title: 'Repeat' }],
  sampler: [{ kind: 'choice', name: 'voicing', title: 'Notes', initial: 'poly', options: [{ value: 'poly', title: 'Many notes' }, { value: 'mono', title: 'One note' }, { value: 'legato', title: 'Legato' }] }, { kind: 'count', name: 'voices', title: 'Voices', initial: 64, low: 1, high: 256 }],
}
const slope: Choice = { kind: 'choice', name: 'slope', title: 'Slope', initial: 12, options: [{ value: 12, title: '12 dB' }, { value: 24, title: '24 dB' }] }
const effects: { [type: string]: Choice[] } = {
  lowpass: [slope], highpass: [slope], bandpass: [slope], compressor: [{ kind: 'layer', name: 'listen_to', title: 'Reacts to', none: 'Itself' }],
}
const modulators: { [type: string]: Choice[] } = {
  lfo: [{ kind: 'choice', name: 'shape', title: 'Shape', initial: 'sine', options: from('sine', 'triangle', 'saw', 'square', 'steps', 'drift') }, { kind: 'switch', name: 'every_note', title: 'Every note', hint: 'Each note has an LFO of its own' }],
  envelope: [{ kind: 'switch', name: 'every_note', title: 'Every note', hint: 'Starts again with each note' }],
  follow: [{ kind: 'layer', name: 'track', title: 'Follows' }],
  signal: [{ kind: 'signal', name: 'signal', title: 'Follows' }],
  control: [{ kind: 'choice', name: 'control', title: 'Follows', initial: 'cc1', options: [{ value: 'cc1', title: 'Modulation wheel' }, { value: 'cc11', title: 'Expression' }, { value: 'cc2', title: 'Breath' }, { value: 'pressure', title: 'Pressure' }] }],
}
const group = (item: Obj): Choice[] => [
  { kind: 'choice', name: 'play_on', title: 'Plays when', initial: 'press', options: [{ value: 'press', title: 'A key is pressed' }, { value: 'first', title: 'A phrase starts' }, { value: 'legato', title: 'Notes are tied' }, { value: 'release', title: 'A key is let go' }, { value: 'pedal_down', title: 'The pedal goes down' }, { value: 'pedal_up', title: 'The pedal comes up' }] },
  { kind: 'choice', name: 'mode', title: 'Pitch and length', initial: 'resample', options: [{ value: 'resample', title: 'Like a tape' }, { value: 'tone', title: 'Keeps its length' }, { value: 'texture', title: 'Grains' }] },
  { kind: 'switch', name: 'one_shot', title: 'To the end', hint: 'Plays on when the key is let go' },
  ...(objects(item.zones).some(z => z.round) ? [{ kind: 'choice', name: 'rounds', title: 'Takes', initial: 'cycle', options: [{ value: 'cycle', title: 'Takes in turn' }, { value: 'random', title: 'Takes at random' }] } as Choice] : []),
  { kind: 'choice', name: 'filter', title: 'Filter', initial: 'none', options: [{ value: 'none', title: 'No filter' }, ...from('lowpass', 'highpass', 'bandpass', 'notch')] },
  ...(item.filter && item.filter !== 'none' ? [slope] : []),
]
const pad: Choice[] = [{ kind: 'switch', name: 'gated', title: 'Stops with its note' }]

const oscillator: Choice[] = [{ kind: 'choice', name: 'wave', title: 'Wave', initial: 'saw', options: [...waves, ...from('noise')] }]
const band: Choice[] = [{ kind: 'choice', name: 'shape', title: 'Shape', initial: 'bell', options: from('bell', 'low_shelf', 'high_shelf') }]
const send: Choice[] = [{ kind: 'switch', name: 'before_fader', title: 'Before the fader', hint: 'Keeps its level when the layer gets quieter' }]

function written(kind: Kind, item: Obj): Choice[] {
  const type = String(item.type ?? '')
  switch (kind) {
    case 'source': return sources[type] ?? []
    case 'effect': return effects[type] ?? []
    case 'modulator': return type === 'lfo' && (item.shape === 'steps' || item.shape === 'drift') ? [...modulators.lfo, variation] : modulators[type] ?? []
    case 'oscillator': return oscillator
    case 'band': return band
    case 'group': return group(item)
    case 'send': return send
    case 'layer': return item.key === undefined ? [] : pad
    default: return []
  }
}
function listed(catalogue: Catalogue, kind: Kind, item: Obj): Options {
  const all = catalogue.choices, type = String(item.type ?? '')
  switch (all && kind) {
    case 'source': return all!.sources[type] ?? {}
    case 'effect': return all!.effects[type] ?? {}
    case 'modulator': return all!.modulators[type] ?? {}
    case 'oscillator': return all!.oscillator
    case 'band': return all!.equaliser_band
    case 'group': return all!.sampler_group ?? {}
    case 'send': return all!.send
    case 'layer': return item.key === undefined ? {} : all!.pad
    default: return {}
  }
}
const elsewhere = ['bypass', 'mute', 'solo']  // these have a button of their own
const rarely = ['rounds', 'slope']           // and these only appear where they do something

export function choicesOf(catalogue: Catalogue, kind: Kind, item: Obj): Choice[] {
  const known = written(kind, item), offered = listed(catalogue, kind, item)
  // An engine that is newer than this file can offer more than is written here.
  const wider = known.map((c): Choice => {
    const more = c.kind === 'choice' ? (offered[c.name] ?? []).filter(v => typeof v !== 'boolean' && !c.options.some(o => o.value === v)) as (string | number)[] : []
    return c.kind === 'choice' && more.length ? { ...c, options: [...c.options, ...from(...more)] } : c
  })
  const others = Object.entries(offered).filter(([name]) => !elsewhere.includes(name) && !(kind === 'group' && rarely.includes(name)) && !known.some(c => c.name === name))
  return [...wider, ...others.map(([name, values]): Choice => values.every(v => typeof v === 'boolean') ? { kind: 'switch', name, title: title(name) }
    : { kind: 'choice', name, title: title(name), initial: values[0] as string | number, options: from(...values as (string | number)[]) })]
}
