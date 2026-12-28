// What can be done with the chosen clips and tracks, from a key, a menu or the bar above a clip.
import type { MenuItem } from '../controls/menu.tsx'
import { openMenu } from '../controls/menu.tsx'
import { studio } from '../core/studio.ts'
import type { Clip, Layer, Obj, Op } from '../core/types.ts'
import { makeOwn, uses } from '../notes/patterns.ts'
import { resolve, settingsOf, title as settingName } from '../sound/address.ts'
import { duplicateLayer, flip, removeLayer } from '../sound/edits.ts'
import { pluginItems, pluginOf } from '../sound/plugins.ts'
import { idOf, objects } from '../sound/types.ts'
import { asClip, copyTo, cut, mute, remove } from './parts.ts'
import { count, after } from './hands.ts'
import { addTrack, homeOf, newTracks } from './newTracks.ts'
import { layerAt, type Part, type Row, title } from './rows.ts'
import { partAt, secondsAt, selectedParts, showTime, table, view } from './view.ts'

let clipboard: Part[] = []

const each = (parts: Part[], label: string, how: (p: Part) => Op[]) => {
  const project = studio.state.project!, clips = parts.map(p => asClip(p, project))
  studio.edit(label, clips.flatMap(({ part, ops }) => [...ops, ...how(part)]))
  return clips.map(c => c.part)
}
export function deleteParts(parts = selectedParts()) {
  if (!parts.length) return
  each(parts, `Removed ${count(parts)}`, p => [remove(p)])
  studio.select({ items: [] })
}
export function muteParts(parts = selectedParts()) {
  const on = parts.some(p => !p.mute)
  if (parts.length) studio.select({ items: each(parts, `${on ? 'Muted' : 'Unmuted'} ${count(parts)}`, p => mute(p, on)).map(p => p.at) })
}
// Puts copies of clips so that the first begins at `start`.
function paste(parts: Part[], start: number, label: string) {
  if (!parts.length) return
  const project = studio.state.project!, first = Math.min(...parts.map(p => p.start))
  const clips = parts.filter(p => layerAt(project, p.track)).map(p => asClip(p, project)), base = clips.flatMap(c => c.ops)
  const { ops, items } = copyTo(after(project, base), table.tempo, clips.map(({ part }) => ({ part, start: start + part.start - first })))
  studio.edit(`${label} ${count(parts)}`, [...base, ...ops])
  studio.select({ layer: parts[0]!.track, setting: null, items })
}
export function duplicate(parts = selectedParts()) {
  if (!parts.length) return
  const { tempo } = table, from = Math.min(...parts.map(p => p.start)), to = Math.max(...parts.map(p => p.end))
  // Patterns go on where they end. Sounds, whose end is a tail, go to the next line of the grid.
  const grid = view.state.grid === 'off' ? 'frame' : view.state.grid
  paste(parts, parts.every(p => p.kind === 'placement') ? to : Math.max(tempo.snap(to, grid), from + 0.1), 'Copied')
}
export const copyParts = () => { clipboard = selectedParts(); if (clipboard.length) studio.tell(`${clipboard.length === 1 ? clipboard[0]!.name || 'Clip' : `${clipboard.length} clips`} copied. Paste puts it at the playhead.`) }
export const cutOut = () => { copyParts(); deleteParts() }
export const pasteParts = () => paste(clipboard, studio.now(), 'Pasted')

export function cutAt(seconds: number, parts = selectedParts()) {
  const project = studio.state.project!, items: string[] = [], ops: Op[] = []
  for (const p of parts) {
    const clip = asClip(p, project), made = cut(after(project, [...ops, ...clip.ops]), table.tempo, clip.part, seconds)
    if (made) { ops.push(...clip.ops, ...made.ops); items.push(made.item) }
  }
  if (!ops.length) return studio.tell('Put the mouse or the playhead inside a clip to cut it')
  studio.edit(`Cut ${count(parts)}`, ops)
  studio.select({ items })
}
// The key cuts what is under the mouse, and otherwise the chosen clips at the playhead.
export function cutHere(clientX: number, at: string | undefined) {
  const part = at ? partAt(at) : undefined
  if (!part) return cutAt(studio.now())
  const s = secondsAt(clientX), line = table.tempo.snap(s, view.state.grid === 'bar' ? 0.25 : view.state.grid)
  cutAt(line > part.start + 0.02 && line < part.end - 0.02 ? line : s, [part])
}
export function loopParts(parts = selectedParts()) {
  if (!parts.length) return
  const from = Math.min(...parts.map(p => p.start)), to = Math.max(...parts.map(p => p.end)), { loop } = studio.state
  studio.setLoop(loop.on && loop.from === from && loop.to === to ? { on: false } : { from, to, on: true })
}
export function zoomToParts() {
  const parts = selectedParts()
  if (parts.length) showTime(Math.min(...parts.map(p => p.start)), Math.max(...parts.map(p => p.end)))
}
export const openPart = (p: Part) => { studio.select({ layer: p.track, setting: null, items: [p.at] }); studio.show(p.kind === 'placement' ? 'notes' : 'sound') }

function layersMenu(p: Part): MenuItem[] {
  const all = layerAt(studio.state.project!, p.track)?.children ?? [], on = (p.item as Clip | undefined)?.layers ?? all.map(l => l.id)
  return [{ title: 'Heard in this clip' }, ...all.map(l => ({ label: title(l), checked: on.includes(l.id), run: () => {
    const next = all.map(x => x.id).filter(id => (id === l.id) !== on.includes(id))
    each([p], `${on.includes(l.id) ? 'Without' : 'With'} ${title(l)} in ${count([p])}`, q => [next.length === all.length ? { op: 'unset', at: `${q.at}/layers` } : { op: 'set', at: `${q.at}/layers`, value: next }])
  } }))]
}

export function partMenu(p: Part, seconds?: number): MenuItem[] {
  const project = studio.state.project!, inner = layerAt(project, p.track)?.children?.length ?? 0, place = { x: 0, y: 0 }
  const use = p.pattern && uses(project, p.pattern.id), own = use && use.length > 1 ? use.find(u => p.at === `${u.track}/source/placements/${u.placement.id}`) : undefined
  return [
    { label: p.kind === 'placement' ? 'Edit the notes' : 'Edit the sound', hint: 'double-click', run: () => openPart(p) },
    { label: 'Duplicate', hint: '⌘D', run: () => duplicate() },
    ...(seconds === undefined ? [] : [{ label: 'Cut here', hint: 'C', run: () => cutAt(seconds, [p]) }]),
    { label: p.mute ? 'Unmute' : 'Mute', run: () => muteParts() },
    { label: 'Loop it', hint: 'R', run: () => loopParts() },
    ...(own ? [{ label: 'Give it its own pattern', hint: `used ${use!.length} times`, run: () => { const c = makeOwn(project, own); studio.edit(c.label, c.ops) } }] : []),
    ...(inner > 1 ? [{ label: 'Layers of this clip…', run: () => openMenu(document.querySelector(`[data-part="${CSS.escape(p.at)}"]`) ?? place, layersMenu(p)) }] : []),
    '-', { label: 'Delete', hint: '⌫', run: () => deleteParts() },
  ]
}

// ----- Tracks -----

export const palette = [
  { name: 'Blue', colour: '#2457d6' }, { name: 'Blue-grey', colour: '#54647c' }, { name: 'Ochre', colour: '#7a5c28' }, { name: 'Green', colour: '#1f7a4d' },
  { name: 'Teal', colour: '#0f7486' }, { name: 'Plum', colour: '#8a3f86' }, { name: 'Brick', colour: '#a3392c' }, { name: 'Graphite', colour: '#4a4d52' },
]
export function rowMenu(row: Row, place: Element): MenuItem[] {
  const { project, catalogue } = studio.state, p = project as unknown as Obj, name = title(row.layer)
  return [
    { label: 'Rename', hint: 'double-click', run: () => view.set({ renaming: row.at }) },
    { label: 'Duplicate', run: () => { const { ops, at } = duplicateLayer(p, catalogue!, row.at); studio.edit(`Copied ${name}`, ops); studio.select({ layer: at, setting: null, items: [] }) } },
    { label: 'Colour…', run: () => openMenu(place, palette.map(c => ({ label: c.name, checked: row.layer.colour === c.colour, run: () => studio.edit(`${name} in ${c.name.toLowerCase()}`, [{ op: 'set', at: `${row.at}/colour`, value: c.colour }]) }))) },
    { label: 'Automate…', run: () => openMenu(place, automationMenu(row, place)) },
    '-', { label: 'Delete', run: () => { studio.edit(`Removed ${name}`, removeLayer(p, catalogue!, row.at)); studio.select({ layer: 'master', setting: null, items: [] }) } },
  ]
}
export const toggle = (row: Row, what: 'mute' | 'solo') => {
  const on = !row.layer[what], name = title(row.layer)
  studio.edit(what === 'mute' ? `${on ? 'Muted' : 'Unmuted'} ${name}` : on ? `${name} alone` : `${name} no longer alone`, [flip(row.at, what, on)])
}

// Every setting of the layer itself, with a mark on the ones that are open. Its effects open a list of their own.
export function automationMenu(row: Row, place: Element): MenuItem[] {
  const { project, catalogue, lanes } = studio.state, root = project as unknown as Obj
  const line = (at: string, name: string) => ({ label: name, checked: lanes.includes(at), run: () => (lanes.includes(at) ? studio.closeLane(at) : studio.automate(at)) })
  const inside = (at: string, name: string): MenuItem | undefined => {
    const found = resolve(root, catalogue!, at), list = found && settingsOf(catalogue!, found)
    return list?.length ? { label: `${name}…`, run: () => openMenu(place, [{ title: name }, ...list.map(s => line(s.at, settingName(s.name)))]) } : undefined
  }
  const l = row.layer as unknown as Obj
  return [
    { title: `Automate ${title(row.layer)}` }, line(`${row.at}/level_db`, 'Level'), line(`${row.at}/pan`, 'Position'), '-',
    ...[row.layer.source ? inside(`${row.at}/source`, 'Source') : undefined, ...objects(l.inserts).map(i => inside(`${row.at}/${idOf(i)}`, settingName(idOf(i)))),
      ...objects(l.sends).map(s => inside(`${row.at}/${idOf(s)}`, `Send to ${settingName(String(s.to).split('/').at(-1)!)}`))].filter(x => !!x),
  ]
}

export function addMenu(files: () => void, place?: Element): MenuItem[] {
  return [
    ...newTracks.map(t => ({ label: t.name, hint: t.hint, run: () => {
      const { project, catalogue, selection } = studio.state, { ops, at } = addTrack(project!, t.make(catalogue!, studio.now()), homeOf(project!, selection.layer, t.name))
      studio.edit(`New track: ${t.name}`, ops)
      studio.select({ layer: at, setting: null, items: t.name === 'Sound effect' ? [`${at}/clips/first`] : [] })
      if (t.name === 'Sound effect') studio.show('sound')
      if (t.name === 'Drums' || t.name === 'Synth') studio.show('notes')
    } })),
    { label: 'Recording…', hint: 'or drop a file', run: files },
    ...(place ? pluginItems(place, 'instrument', p => {
      const { project, selection } = studio.state, plugin = pluginOf(p), { ops, at } = addTrack(project!, { name: p.name, kind: 'track', source: { type: 'plugin', plugins: [plugin], placements: [] } } as unknown as Omit<Layer, 'id'>, homeOf(project!, selection.layer, 'Synth'))
      studio.edit(`New track: ${p.name}`, ops)
      studio.select({ layer: at, setting: null, items: [] })
      studio.show('sound')  // whose card tells that the window opens
      return `${at}/source/${plugin.id}`
    }) : []),
  ]
}
