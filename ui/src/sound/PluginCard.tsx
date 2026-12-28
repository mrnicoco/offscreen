// A sound made by plugins of the studio PC: whether its recording is up to date, and the plugins with the settings that they share.
import { useEffect } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Setting } from '../controls/Setting.tsx'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import type { Op, Parameter } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Found, parametersOf, resolve } from './address.ts'
import { Choices, Power, project } from './Choices.tsx'
import { sourceItems } from './sources.ts'
import { getProgram } from '../app/program.ts'
import { onWindows, openPluginWindow, showPluginWindow, view } from '../window/view.ts'
import { useStore } from '../core/store.ts'
import { idOf, isObj, objects, type Obj } from './types.ts'
import { wordsOf } from './words.ts'

export function PluginCard({ found }: { found: Found }) {
  const source = found.value as Obj, plugins = objects(source.plugins)
  const first = source.file === undefined ? 1 : 0  // the instrument stays in front, and a recording has none
  return <>
    <Recording found={found} />
    {plugins.map((p, i) => {
      const at = `${found.at}/${idOf(p)}`, move = (before?: Obj): Op[] => [{ op: 'move', at, to: `${found.at}/plugins`, ...(before ? { before: idOf(before) } : {}) }]
      return <Plugin key={at} at={at} {...(i > first ? { earlier: move(plugins[i - 1]) } : {})} {...(i >= first && i < plugins.length - 1 ? { later: move(plugins[i + 2]) } : {})} fixed={i < first} />
    })}
  </>
}

// The studio PC records these sounds ahead of time, after every change that they need it for.
function Recording({ found }: { found: Found }) {
  const bake = useStudio(s => s.bakes.find(b => b.path === found.at)), done = useStudio(s => (bake ? s.baking[bake.key] : undefined)), computer = useStudio(s => s.computer)
  const source = found.value as Obj, take = typeof source.take === 'number' ? source.take : 1
  const waits = bake && bake.state !== 'ready', empty = source.file === undefined && !objects(source.notes).length && !objects(source.placements).length
  const says = empty ? 'Nothing to record yet' : !bake ? 'No recording yet' : bake.state === 'ready' ? 'Up to date' : done !== undefined ? `Recording, ${Math.round(done * 100)} %` : computer === false ? 'Waits for the studio PC' : 'Waits to be recorded'
  return <section className="card recording">
    <header><button className="kind" aria-haspopup="menu" title="Make this sound with something else" onClick={e => openMenu(e.currentTarget, sourceItems(e.currentTarget, found.layer, source), 'Source')}>Recording<Icon name="open" size={9} /></button></header>
    <div className="body stack">
      <p role="status" data-waits={waits || undefined}><b>{says}</b></p>
      {waits && done !== undefined && <progress value={done} aria-label="Recording" />}
      {empty && <p className="soft">It has no notes. Add some in the Notes tab.</p>}
      {bake?.state === 'old' && <p className="soft">You hear the sound from before the last change.</p>}
      {bake?.state === 'missing' && <p className="soft">This layer is silent until then.</p>}
      <button className="button" title="Records it again, for a plugin that never plays twice the same" onClick={() => studio.edit(`Recorded ${wordsOf(found)} again`, [{ op: 'set', at: `${found.at}/take`, value: take + 1 }])}>Record again</button>
      <Choices found={found} />
    </div>
  </section>
}

function Plugin({ at, earlier, later, fixed }: { at: string; earlier?: Op[]; later?: Op[]; fixed: boolean }) {
  const found = useFound(at), computer = useStudio(s => s.computer), open = useStudio(s => s.windows.includes(at)), opening = useStudio(s => !open && s.opening.includes(at)), kind = String((found?.value as Obj | undefined)?.plugin ?? '')
  const shows = useStudio(s => s.shows), here = useStore(view, v => v.at === at), showsHere = shows && !onWindows
  useEffect(() => { if (kind && computer) studio.describe(kind) }, [kind, computer])
  if (!found) return null
  const plugin = found.value as Obj, shared = isObj(plugin.parameters) ? Object.keys(plugin.parameters) : [], words = wordsOf(found), off = plugin.bypass === true
  const nameOf = (id: string) => resolve(project(), studio.state.catalogue!, `${at}/parameters/${id}`)?.name ?? id
  const more: MenuItem[] = [
    ...(!computer || off || !shows ? [] : [
      ...(!open && showsHere ? [{ label: 'Open its window on the PC only', run: () => studio.openWindow(at, true) }] : []),
      ...(open && showsHere && !here ? [{ label: 'Close its window on the PC', run: () => studio.openWindow(at, false) }] : []),
      ...(onWindows && !here ? [{ label: 'Show its window here', hint: 'For another computer than the studio PC', run: () => showPluginWindow(at) }] : []),
    ]),
    { label: 'Move earlier', disabled: !earlier, run: () => studio.edit(`Moved ${words} earlier`, earlier!) },
    { label: 'Move later', disabled: !later, run: () => studio.edit(`Moved ${words} later`, later!) },
    { label: 'Remove', disabled: fixed, run: () => { studio.select({ setting: null }); studio.edit(`Removed ${words}`, [{ op: 'remove', at }]) } },
    ...(shared.length ? [{ title: 'Take a setting off this card' }, ...shared.map((id): MenuItem => ({ label: nameOf(id), run: () => { studio.select({ setting: null }); studio.edit(`Took ${nameOf(id)} off ${words}`, [{ op: 'unset', at: `${at}/parameters/${id}` }]) } }))] : []),
  ]
  return <section className="card effect" data-card={at} data-off={off || undefined}>
    <header>
      <Power found={found} /><h3 className="grow">{found.name}</h3>
      <button className="button quiet small" aria-haspopup="menu" aria-label={`More for ${found.name}`} onClick={e => openMenu(e.currentTarget, more, `More for ${found.name}`)}>•••</button>
    </header>
    <div className="body">
      <div className="stack">
        {computer !== null && <button className="button window" aria-pressed={here || (open && !showsHere)} disabled={!computer || off} onClick={() => { if (here || (open && !showsHere)) studio.openWindow(at, false); else openPluginWindow(at) }}>{here || (open && !showsHere) ? 'Close its window' : opening ? 'Opening its window…' : open ? 'Show its window' : showsHere ? 'Open its window' : 'Open its window on the PC'}</button>}
        {computer === false && <p className="soft note">The studio PC is not connected, so its window can't open.</p>}
        {open && !here && <p className="soft note">Its window is open on the screen of the studio PC.</p>}
        {computer && !shows && !onWindows && <p className="soft note">To see and use its window here, <button className="link" onClick={getProgram}>download the new plugin program</button> and start it on the PC.</p>}
        {opening && <p className="soft note">The studio PC opens its window. Large plugins take a while.</p>}
        {shared.length > 0 && <div className="knobs two">{shared.map(n => <Setting key={n} at={`${at}/parameters/${n}`} />)}</div>}
        <p className="soft note">{typeof plugin.state === 'string' ? 'What you set in its window is saved in this project.' : 'What you change in its window will be saved in this project.'}</p>
        {!shared.length && <p className="soft note">Add a setting to change or move it here.</p>}
      </div>
      <button className="button small" aria-haspopup="menu" onClick={e => chooseSetting(e.currentTarget, at, words)}><Icon name="plus" size={11} />Setting</button>
    </div>
  </section>
}

// Brings settings of the plugin to its card, where they can be changed and moved. Those that were just turned come first.
function chooseSetting(place: Element, at: string, words: string) {
  const { catalogue, moved, computer } = studio.state, plugin = resolve(project(), catalogue!, at)!.value as Obj, all = parametersOf(catalogue!, plugin), turned = moved[at] ?? {}
  if (!all.length) return studio.tell(computer ? 'The studio PC is still reading the settings of this plugin' : 'The names of its settings come from the studio PC, which is not connected')
  const has = isObj(plugin.parameters) ? plugin.parameters : {}, left = all.filter(p => !(p.id in has))
  const item = (p: Parameter): MenuItem => ({ label: p.name || `Setting ${p.id}`, run: () => {
    studio.edit(`Added ${p.name} to ${words}`, [{ op: 'set', at: `${at}/parameters/${p.id}`, value: turned[p.id] ?? p.value ?? p.initial }])
    studio.select({ setting: `${at}/parameters/${p.id}` })
  } })
  const groups = Map.groupBy(left, p => p.group ?? ''), latest = left.filter(p => p.id in turned)
  openMenu(place, [...(latest.length ? [{ title: 'Just turned in its window' }, ...latest.map(item)] : []), ...[...groups].flatMap(([name, list]) => [{ title: name || 'Settings' }, ...list.map(item)])], `Settings of ${words}`)
}
