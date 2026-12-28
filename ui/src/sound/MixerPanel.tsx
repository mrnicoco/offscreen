// Every track side by side, in groups, with their effects, sends and levels.
import { useMemo, useRef, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { Meter } from '../controls/Meter.tsx'
import { Setting } from '../controls/Setting.tsx'
import { solid } from '../core/colour.ts'
import { startDrag } from '../core/drag.ts'
import { keep, kept } from '../core/keep.ts'
import { studio } from '../core/studio.ts'
import { useStudio } from '../core/useStudio.ts'
import { Dial } from '../mix/Dial.tsx'
import { coloursOf } from '../mix/View.tsx'
import type { Project } from '../core/types.ts'
import { layerName, title } from './address.ts'
import { chooseEffect, chooseSend, Switches, useEffectDrop } from './cards.tsx'
import { nameAt } from './Choices.tsx'
import { idOf, join, objects, type Obj } from './types.ts'
import { useEdgeScroll } from './useEdgeScroll.ts'
import './sound.css'

type Row = { at: string; layer: Obj; kind: 'track' | 'layer' | 'group' | 'bus' | 'master' }

// A group comes after what it holds, as the sound does.
export function strips(project: Obj, withLayers: boolean): Row[] {
  const out: Row[] = []
  const add = (list: Obj[], outside: string) => {
    for (const layer of list) {
      const at = join(outside, idOf(layer)), kind = layer.kind === 'group' || layer.kind === 'bus' ? layer.kind : 'track'
      if (kind === 'group') add(objects(layer.children), at)
      out.push({ at, layer, kind })
      if (kind !== 'group' && withLayers) inside(objects(layer.children), at)
    }
  }
  const inside = (list: Obj[], outside: string) => { for (const layer of list) { const at = join(outside, idOf(layer)); out.push({ at, layer, kind: 'layer' }); inside(objects(layer.children), at) } }
  add(objects(project.tracks), '')
  return [...out, { at: 'master', layer: (project.master ?? {}) as Obj, kind: 'master' }]
}

export function MixerPanel() {
  const project = useStudio(s => s.project) as unknown as Obj, [layers, setLayers] = useState(() => kept('mixer.layers', false)), desk = useRef<HTMLDivElement>(null)
  // The screen for the mix shows narrow strips, unless somebody wants more.
  const screen = useStudio(s => s.screen), [full, setFull] = useState(() => ({ edit: kept('mixer.full.edit', true), mix: kept('mixer.full.mix', false) })), wide = full[screen], colours = useMemo(() => coloursOf(project as unknown as Project), [project])
  useEdgeScroll(desk)
  return <div className="sound">
    <div className="head"><h2>Every track</h2><span className="grow" /><button className="button" aria-pressed={wide} onClick={() => { setFull({ ...full, [screen]: !wide }); keep(`mixer.full.${screen}`, !wide) }}>Show effects and sends</button><button className="button" aria-pressed={layers} onClick={() => { setLayers(!layers); keep('mixer.layers', !layers) }}>Show layers</button></div>
    <div ref={desk} className="mixer" data-narrow={!wide || undefined}>{strips(project, layers).map(r => <Strip key={r.at} {...r} full={wide} colour={solid(colours.get(r.at) ?? '')} />)}</div>
  </div>
}

function Strip({ at, layer, kind, full, colour }: Row & { full: boolean; colour: string }) {
  const box = useRef<HTMLElement>(null), selected = useStudio(s => s.selection.layer === at), name = kind === 'master' ? 'Master' : layerName(layer)
  useEffectDrop(box, at)
  const select = () => studio.select({ layer: at, setting: null, items: [] })
  return <section ref={box} className="strip" data-kind={kind} data-on={selected || undefined} aria-label={name}>
    <button className="name cut" title={`${at}\nDouble-click to open its sound`} onClick={select} onDoubleClick={() => { select(); studio.show('sound') }}>{name}</button>
    <div className="works">{kind !== 'master' && kind !== 'layer' && <Dial at={at} colour={colour} />}{full && <><div className="inserts">
      {objects(layer.inserts).map(e => { const to = join(at, idOf(e)); return <button key={to} className="button small cut" data-off={e.bypass === true || undefined} title="Click to open it, drag to move it"
        onPointerDown={d => { if (!d.button) startDrag(d, { kind: 'effect', at: to }, { label: title(idOf(e)), click: () => { select(); studio.show('sound') } }) }}
        onKeyDown={k => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); select(); studio.show('sound') } }}>{title(idOf(e))}</button> })}
      <button className="button quiet small" aria-haspopup="menu" aria-label={`Add an effect to ${name}`} onClick={e => chooseEffect(e.currentTarget, at)}><Icon name="plus" size={10} />Effect</button>
    </div>
    <div className="sends">
      {objects(layer.sends).map(s => <Setting key={idOf(s)} at={join(at, idOf(s))+'/level_db'} label={nameAt(String(s.to))} look="value" />)}
      {kind !== 'master' && <button className="button quiet small" aria-haspopup="menu" aria-label={`Send ${name} to another track`} onClick={e => chooseSend(e.currentTarget, at)}><Icon name="plus" size={10} />Send</button>}
    </div></>}</div>
    <div className="level"><Setting at={`${at}/level_db`} look="fader" /><Meter at={at} style={{ width: 8 }} /></div>
    <div className="foot"><Setting at={`${at}/pan`} look="value" />{kind !== 'master' && <Switches at={at} layer={layer} />}</div>
  </section>
}
