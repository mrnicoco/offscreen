import type { MenuItem } from '../controls/menu.tsx'
import { studio } from '../core/studio.ts'
import { nameAt } from './Choices.tsx'
import { newSources } from './edits.ts'
import { pluginItems, pluginOf } from './plugins.ts'
import { idOf, objects, type Obj } from './types.ts'

// What else can make this sound. Another kind of source keeps the notes, because they are not part of the sound.
export function sourceItems(place: Element, at: string, source: Obj): MenuItem[] {
  const type = String(source.type), plays = objects(source.notes).length + objects(source.placements).length > 0
  const change = (name: string, to: Obj) => {
    const kept = to.type === 'synth' || to.type === 'plugin' ? Object.fromEntries(['notes', 'placements', 'controls'].filter(k => source[k] !== undefined).map(k => [k, source[k]!])) : {}
    studio.edit(`Made ${nameAt(at)} with ${name}`, [{ op: 'set', at: `${at}/source`, value: { ...to, ...kept } }])
    studio.select({ setting: null })
  }
  return [{ title: 'Make this sound with' },
    ...newSources.filter(s => !plays || s.type === 'synth').map(s => ({ label: s.name, checked: s.type === type, run: () => { if (s.type !== type) change(`a ${s.name.toLowerCase()}`, s.source) } })),
    ...pluginItems(place, 'instrument', p => { const plugin = pluginOf(p); change(p.name, { type: 'plugin', plugins: [plugin] }); return `${at}/source/${idOf(plugin)}` })]
}
