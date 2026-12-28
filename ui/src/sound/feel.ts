// Brighter, darker, longer, shorter: finds the settings of a sound that do this, whatever it is made of, and moves them together.
import { fromKnob, tidy, toKnob } from '../controls/scale.ts'
import { resolve } from './address.ts'
import { baseOf } from './evaluate.ts'
import { idOf, isObj, objects, type Catalogue, type Obj, type Op, type Spec } from './types.ts'

export type Quality = 'bright' | 'long'
export type Part = { at: string; spec: Spec; value: number }

const inSource: { [quality in Quality]: { [type: string]: string[] } } = {
  bright: { synth: ['cutoff_hz'] }, long: { tone: ['decay_s'], noise: ['decay_s'], synth: ['decay_s', 'release_s'], file: ['fade_out_s'] },
}
const inEffects: { [quality in Quality]: { [type: string]: string[] } } = {
  bright: { lowpass: ['cutoff_hz'], bandpass: ['cutoff_hz'], echo: ['dark_hz'], reverb: ['damping_hz'] }, long: { reverb: ['decay_s'] },
}

// The layer's own settings, or those of what it holds if it has none.
export function partsOf(project: Obj, catalogue: Catalogue, layer: string, quality: Quality): Part[] {
  const out: Part[] = []
  const take = (at: string) => {
    const found = resolve(project, catalogue, at)
    if (!found?.spec) return
    const value = baseOf(found.value, found.spec)
    if (quality === 'long' && value === 0) return  // a decay of 0 is a sound without an end, so it can't get longer
    out.push({ at, spec: found.spec, value })
  }
  const own = (l: Obj, at: string) => {
    if (isObj(l.source)) for (const name of inSource[quality][String(l.source.type)] ?? []) take(`${at}/source/${name}`)
    for (const e of objects(l.inserts)) if (e.bypass !== true) for (const name of inEffects[quality][String(e.type)] ?? []) take(`${at}/${idOf(e)}/${name}`)
  }
  const deep = (l: Obj, at: string) => { own(l, at); for (const c of objects(l.children)) deep(c, `${at}/${idOf(c)}`) }
  const top = resolve(project, catalogue, layer)?.value
  if (!isObj(top)) return []
  own(top, layer)
  if (!out.length || objects(top.children).length) { out.length = 0; deep(top, layer) }
  return out
}

// Moves each part by the same share of its knob.
export const push = (parts: Part[], by: number): Op[] =>
  parts.map(({ at, spec, value }) => ({ op: 'set', at, value: tidy(fromKnob(spec, Math.min(1, Math.max(0, toKnob(spec, value) + by)))) }))
