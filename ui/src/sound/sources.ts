import type { MenuItem } from '../controls/menu.tsx'
import { studio } from '../core/studio.ts'
import { resolve } from './address.ts'
import { nameAt, project } from './Choices.tsx'
import { chooseInstrument } from '../sampler/library.ts'
import { newSources, notesOf, takesNotes } from './edits.ts'
import { pluginItems, pluginOf } from './plugins.ts'
import { idOf, objects, type Obj } from './types.ts'

// What else can make this sound. Another kind of source keeps the notes, because they are not part of the sound.
export function sourceItems(place: Element, at: string, source: Obj): MenuItem[] {
  const type = String(source.type), plays = objects(source.notes).length + objects(source.placements).length > 0
  const change = (name: string, to: Obj) => {
    studio.edit(`Made ${nameAt(at)} with ${name}`, [{ op: 'set', at: `${at}/source`, value: { ...to, ...(takesNotes(to) ? notesOf(source) : {}) } }])
    studio.select({ setting: null })
  }
  return [{ title: 'Make this sound with' },
    ...newSources.filter(s => !plays || s.type === 'synth').map(s => ({ label: s.name, checked: s.type === type, run: () => { if (s.type !== type) change(`a ${s.name.toLowerCase()}`, s.source) } })),
    // A drum pad is hit instead of played, so it has no notes for an instrument.
    ...(studio.state.catalogue?.sampler_group && (resolve(project(), studio.state.catalogue, at)?.value as Obj | undefined)?.key === undefined ? [{ label: 'An instrument…', hint: 'recorded', checked: type === 'sampler', run: () => chooseInstrument(at) }] : []),
    ...pluginItems(place, 'instrument', p => { const plugin = pluginOf(p); change(p.name, { type: 'plugin', plugins: [plugin] }); return `${at}/source/${idOf(plugin)}` })]
}
