// The sound editor: one layer at a time, with everything that shapes it from left to right.
import { Fragment, useEffect, useRef, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Typed } from '../controls/Setting.tsx'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { chain, type Found, layerName, resolve } from './address.ts'
import { AddEffect, chooseEffect, EffectCard, LayersCard, OutputCard, PushPad, SourceCard } from './cards.tsx'
import { nameAt, project } from './Choices.tsx'
import { addLayer, duplicateLayer, newSources, removeLayer } from './edits.ts'
import { pluginItems, pluginOf } from './plugins.ts'
import { SettingColumn } from './SettingColumn.tsx'
import { idOf, isObj, join, objects, type Obj } from './types.ts'
import { useEdgeScroll } from './useEdgeScroll.ts'
import './sound.css'

const parentOf = (at: string) => at.slice(0, Math.max(0, at.lastIndexOf('/')))
const go = (layer: string) => studio.select({ layer, setting: null, items: [] })

export function SoundPanel() {
  const at = useStudio(s => s.selection.layer), found = useFound(at)
  if (!found || found.kind !== 'layer') return <p className="empty">Choose a sound on the timeline to open it here.</p>
  return <div className="sound"><Head found={found} /><Chain key={at} found={found} /></div>
}

function chooseLayer(place: Element, into: string) {
  const inside = resolve(project(), studio.state.catalogue!, into)?.value as Obj | undefined
  const drums = isObj(inside?.source) && inside.source.type === 'drums'
  const add = (name: string, content: Obj) => {
    const { ops, at } = addLayer(project(), studio.state.catalogue!, into, name, content)
    studio.edit(`Added ${name} to ${nameAt(into)}`, ops)
    go(at)
    return at
  }
  if (drums) {  // a pad needs a key of its own, and the starter kit has some
    const used = new Set(objects(inside!.children).map(c => c.key)), kit = studio.state.catalogue!.drum_kit.filter(p => !used.has(p.key as number))
    let key = 36
    while (used.has(key)) ++key
    return openMenu(place, [{ title: 'New pad' }, ...kit.map((p): MenuItem => ({ label: p.name ?? p.id, run: () => { const { id: _, ...pad } = p as unknown as Obj; add(String(pad.name ?? p.id), pad) } })), '-',
      ...newSources.filter(s => s.type !== 'synth').map((s): MenuItem => ({ label: s.name, run: () => add(s.name, { key, source: s.source }) }))], 'New pad')
  }
  openMenu(place, [{ title: `New layer in ${nameAt(into)}` }, ...newSources.map((s): MenuItem => ({ label: s.name, run: () => add(s.name, { source: s.source }) })), ...pluginItems(place, 'instrument', p => { const plugin = pluginOf(p); return `${add(p.name, { source: { type: 'plugin', plugins: [plugin] } })}/source/${idOf(plugin)}` }), '-', { label: 'Empty, to hold other layers', run: () => add('Layers', { children: [] }) }], 'New layer')
}

function Head({ found }: { found: Found }) {
  const layer = found.value as Obj, hasLayers = objects(layer.children).length > 0, [renaming, setRenaming] = useState(false)
  const holder = hasLayers || !found.at.includes('/') ? found.at : parentOf(found.at), inside = useFound(holder)
  const alone = useStudio(s => s.listen.solo?.length === 1 && s.listen.solo[0] === found.at), master = found.at === 'master'
  if (!inside) return null
  const above = inside.trail.slice(0, -1), children = objects((inside.value as Obj).children)
  const remove = () => {
    const ops = removeLayer(project(), studio.state.catalogue!, found.at)
    go(parentOf(found.at) || 'master')
    studio.edit(`Removed ${found.name}`, ops)
  }
  const more: MenuItem[] = [
    { label: 'Rename', run: () => setRenaming(true) },
    { label: 'Add a layer inside', run: () => chooseLayer(document.querySelector('.sound > .head .more')!, found.at) },
    { label: 'Duplicate', run: () => { const { ops, at } = duplicateLayer(project(), studio.state.catalogue!, found.at); studio.edit(`Duplicated ${found.name}`, ops); go(at) } },
    '-', { label: 'Remove', run: remove },
  ]
  const tab = (at: string, name: string) => at === found.at && renaming
    ? <Typed key={at} start={name} label="Name" done={text => { setRenaming(false); if (text?.trim() && text.trim() !== name) studio.edit(`Renamed ${name} to ${text.trim()}`, [{ op: 'set', at: `${at}/name`, value: text.trim() }]) }} />
    : <button key={at} role="tab" aria-selected={at === found.at} onClick={() => go(at)} onDoubleClick={() => { if (at !== 'master') setRenaming(true) }}>{name}</button>
  return <div className="head">
    {above.map(s => <Fragment key={s.at}><button className="button quiet" onClick={() => go(s.at)}>{s.name}</button><Icon name="open" size={9} /></Fragment>)}
    <div className="layer-tabs" role="tablist" aria-label="Layers">
      {tab(holder, children.length && !(holder === found.at && renaming) ? `All of ${inside.name}` : inside.name)}
      {children.map(c => tab(join(holder, idOf(c)), layerName(c)))}
    </div>
    {!master && <button className="button quiet" aria-haspopup="menu" onClick={e => chooseLayer(e.currentTarget, holder)}><Icon name="plus" size={11} />Layer</button>}
    <span className="grow" />
    {!master && <button className="button" aria-pressed={alone} title="Hear only this, for yourself. The project does not change." onClick={() => studio.hear(alone ? {} : { solo: [found.at] })}>Hear alone</button>}
    <button className="button" aria-haspopup="menu" onClick={e => chooseEffect(e.currentTarget, found.at)}><Icon name="plus" size={11} />Effect</button>
    {!master && <button className="button more" aria-haspopup="menu" aria-label={`More for ${found.name}`} onClick={e => openMenu(e.currentTarget, more, `More for ${found.name}`)}>•••</button>}
  </div>
}

function Chain({ found }: { found: Found }) {
  const layer = found.value as Obj, setting = useStudio(s => s.selection.setting), box = useRef<HTMLDivElement>(null)
  const open = useFound(setting ?? 'master'), columns = setting && open?.spec && open.layer === found.at ? chain(open) : []
  // The columns stand beside the card that holds the knob they belong to.
  const owner = columns.length ? open!.trail.find((s, i) => i > 0 && open!.trail[i - 1].at === found.at && s.kind !== 'layer') : undefined
  const beside = (kinds: string[], at?: string) => owner && kinds.includes(owner.kind) && (!at || owner.at === at) ? columns.map(c => <SettingColumn key={c} at={c} />) : null
  const inserts = objects(layer.inserts), deepest = columns.at(-1)
  const movers = open && isObj(open.value) ? objects(open.value.modulators).length + (Array.isArray(open.value.curve) ? 1 : 0) : 0
  const drums = isObj(layer.source) && layer.source.type === 'drums'

  useEdgeScroll(box)
  useEffect(() => {
    if (!deepest) return
    const last = [...(box.current?.querySelectorAll('.column > header, .column .mover') ?? [])].at(-1)
    last?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [deepest, movers])

  return <div ref={box} className="chain">
    {found.at !== 'master' && <PushPad at={found.at} />}
    {objects(layer.children).length > 0 && <LayersCard found={found} />}
    {isObj(layer.source) && !drums && <SourceCard at={found.at} />}
    {beside(['source'])}
    {inserts.map(e => { const at = join(found.at, idOf(e)); return <Fragment key={at}><AddEffect layer={found.at} before={idOf(e)} /><EffectCard at={at} />{beside(['effect'], at)}</Fragment> })}
    <AddEffect layer={found.at} />
    <OutputCard found={found} />
    {beside(['setting', 'send'])}
  </div>
}
