// The settings that are a choice or a switch instead of a number. The catalogue does not list them, so they are written here,
// as engine/src/builder.cpp reads them.
import type { Kind } from './address.ts'
import type { Obj } from './types.ts'

export type Choice = { name: string; title: string } & (
  | { kind: 'choice'; initial: string | number; options: { value: string | number; title: string }[] }
  | { kind: 'switch'; hint?: string }
  | { kind: 'count'; initial: number; low: number; high: number }
  | { kind: 'layer'; none?: string }  // the address of another layer
)
const from = (...names: string[]) => names.map(value => ({ value, title: value.charAt(0).toUpperCase() + value.slice(1).replace('_', ' ') }))
const waves = from('sine', 'triangle', 'saw', 'square')
const variation: Choice = { kind: 'count', name: 'seed', title: 'Variation', initial: 1, low: 1, high: 9999 }

const sources: { [type: string]: Choice[] } = {
  tone: [{ kind: 'choice', name: 'wave', title: 'Wave', initial: 'sine', options: waves }],
  noise: [{ kind: 'choice', name: 'colour', title: 'Colour', initial: 'white', options: from('white', 'pink') }, variation],
  synth: [{ kind: 'count', name: 'unison', title: 'Voices', initial: 1, low: 1, high: 9 }, variation],
  file: [{ kind: 'switch', name: 'loop', title: 'Repeat' }],
}
const slope: Choice = { kind: 'choice', name: 'slope', title: 'Slope', initial: 12, options: [{ value: 12, title: '12 dB' }, { value: 24, title: '24 dB' }] }
const effects: { [type: string]: Choice[] } = {
  lowpass: [slope], highpass: [slope], bandpass: [slope], compressor: [{ kind: 'layer', name: 'listen_to', title: 'Reacts to', none: 'Itself' }],
}
const modulators: { [type: string]: Choice[] } = {
  lfo: [{ kind: 'choice', name: 'shape', title: 'Shape', initial: 'sine', options: from('sine', 'triangle', 'saw', 'square', 'steps', 'drift') }],
  envelope: [{ kind: 'switch', name: 'every_note', title: 'Every note', hint: 'Starts again with each note' }],
  follow: [{ kind: 'layer', name: 'track', title: 'Follows' }],
}
const pad: Choice[] = [{ kind: 'switch', name: 'gated', title: 'Stops with its note' }]

export function choicesOf(kind: Kind, item: Obj): Choice[] {
  const type = String(item.type ?? '')
  switch (kind) {
    case 'source': return sources[type] ?? []
    case 'effect': return effects[type] ?? []
    case 'modulator': return type === 'lfo' && (item.shape === 'steps' || item.shape === 'drift') ? [...modulators.lfo, variation] : modulators[type] ?? []
    case 'oscillator': return [{ kind: 'choice', name: 'wave', title: 'Wave', initial: 'saw', options: [...waves, ...from('noise')] }]
    case 'band': return [{ kind: 'choice', name: 'shape', title: 'Shape', initial: 'bell', options: from('bell', 'low_shelf', 'high_shelf') }]
    case 'send': return [{ kind: 'switch', name: 'before_fader', title: 'Before the fader', hint: 'Keeps its level when the layer gets quieter' }]
    case 'layer': return item.key === undefined ? [] : pad
    default: return []
  }
}
