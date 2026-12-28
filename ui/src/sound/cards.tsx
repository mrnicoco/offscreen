// The cards of a layer in the order that the sound takes: what it holds, its source, its effects, and where it goes.
import { type PointerEvent, type ReactNode, useMemo, useRef, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Setting, Typed } from '../controls/Setting.tsx'
import { useFound } from '../controls/useFound.ts'
import { type Carried, pull, startDrag } from '../core/drag.ts'
import { studio } from '../core/studio.ts'
import { useDrop } from '../core/useDrop.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Found, layerName, resolve, settingsOf, title } from './address.ts'
import { Choices, layerItems, nameAt, Power, project } from './Choices.tsx'
import { EffectGraph, hasGraph } from './EffectGraph.tsx'
import { addEffect, addSend, flip, fresh, moveEffect, sendTargets } from './edits.ts'
import { partsOf, push } from './feel.ts'
import { PluginCard } from './PluginCard.tsx'
import { SamplerCard } from '../sampler/SamplerCard.tsx'
import { pluginItems, pluginOf } from './plugins.ts'
import { sourceItems } from './sources.ts'
import { idOf, isObj, join, objects, type Obj } from './types.ts'
import { wordsOf } from './words.ts'

const lastOf = (at: string) => at.slice(at.lastIndexOf('/') + 1)

function Card({ name, head, children, className = '', ...rest }: { name: ReactNode; head?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`card ${className}`} {...rest}><header>{name}{head}</header><div className="body">{children}</div></section>
}
export function Knobs({ found }: { found: Found }) {
  const catalogue = useStudio(s => s.catalogue)!
  const all = useMemo(() => settingsOf(catalogue, found), [catalogue, found])
  return all.length > 0 && <div className="knobs two">{all.map(s => <Setting key={s.name} at={s.at} />)}</div>
}

// ---- Push the sound

export function PushPad({ at }: { at: string }) {
  const puck = useRef<HTMLSpanElement>(null), root = useStudio(s => s.project), catalogue = useStudio(s => s.catalogue)!
  const [bright, long] = useMemo(() => { const p = root as unknown as Obj; return [partsOf(p, catalogue, at, 'bright').length > 0, partsOf(p, catalogue, at, 'long').length > 0] }, [root, catalogue, at])
  if (!bright && !long) return null
  const down = (e: PointerEvent) => {
    if (e.button) return
    const b = partsOf(project(), catalogue, at, 'bright'), l = partsOf(project(), catalogue, at, 'long'), gesture = studio.gesture(), name = nameAt(at)
    let x = 0, y = 0
    const rest = () => { if (puck.current) puck.current.style.translate = '' }
    pull(e, {
      move: (dx, dy, e) => {
        const fine = e.shiftKey ? 0.2 : 1
        x = b.length ? dx : 0; y = l.length ? dy : 0
        puck.current!.style.translate = `${Math.max(-70, Math.min(70, x))}px ${Math.max(-60, Math.min(60, y))}px`
        gesture.update([...push(b, x / 260 * fine), ...push(l, -y / 260 * fine)])
      },
      end: moved => {
        rest()
        const words = [Math.abs(x) > 6 && (x > 0 ? 'brighter' : 'darker'), Math.abs(y) > 6 && (y < 0 ? 'longer' : 'shorter')].filter(Boolean).join(' and ')
        if (moved && words) gesture.commit(`Made ${name} ${words}`); else gesture.cancel()
      },
      cancel: () => { rest(); gesture.cancel() },
    })
  }
  return <Card name={<h3>Push the sound</h3>}>
    <div className="push" onPointerDown={down} title="Drag the button. Shift goes slower.">
      {long && <><span className="top">Longer</span><span className="bottom">Shorter</span></>}
      {bright && <><span className="left">Darker</span><span className="right">Brighter</span></>}
      <span ref={puck} className="puck" />
    </div>
  </Card>
}

// ---- The layers inside

export function LayersCard({ found }: { found: Found }) {
  const children = objects((found.value as Obj).children), drums = isObj((found.value as Obj).source) && ((found.value as Obj).source as Obj).type === 'drums'
  return <Card name={<h3>{drums ? 'Pads' : 'Layers'} of {found.name}</h3>} className="layers">
    {children.map(c => <LayerLine key={idOf(c)} at={join(found.at, idOf(c))} layer={c} />)}
  </Card>
}
function LayerLine({ at, layer }: { at: string; layer: Obj }) {
  return <div className="layer-line">
    <button className="name cut" onClick={() => studio.select({ layer: at, setting: null, items: [] })}>{layerName(layer)}</button>
    <Setting at={`${at}/level_db`} look="value" label="Level" />
    <Switches at={at} layer={layer} />
  </div>
}
export function Switches({ at, layer }: { at: string; layer: Obj }) {
  const name = layerName(layer), go = (what: 'mute' | 'solo') => studio.edit(`${layer[what] === true ? 'End ' : ''}${what} ${name}`.replace(/^./, c => c.toUpperCase()), [flip(at, what, layer[what] !== true)])
  return <span className="switches">
    <button aria-pressed={layer.mute === true} aria-label={`Mute ${name}`} title="Mute" data-what="mute" onClick={() => go('mute')}>M</button>
    <button aria-pressed={layer.solo === true} aria-label={`Solo ${name}`} title="Solo" data-what="solo" onClick={() => go('solo')}>S</button>
  </span>
}

// ---- What makes the sound

export function SourceCard({ at }: { at: string }) {
  const found = useFound(`${at}/source`)
  if (!found) return null
  const source = found.value as Obj, type = String(source.type)
  if (type === 'plugin') return <PluginCard found={found} />
  if (type === 'sampler') return <SamplerCard found={found} at={at} />
  const kind = type === 'drums' ? <h3>Drum pads</h3>
    : <button className="kind" aria-haspopup="menu" title="Make this sound with something else" onClick={e => openMenu(e.currentTarget, sourceItems(e.currentTarget, at, source), 'Source')}>{found.name}<Icon name="open" size={9} /></button>
  if (type === 'drums') return null
  return <Card name={kind} head={typeof source.file === 'string' && <span className="soft cut">{lastOf(source.file)}</span>}>
    <div className="stack"><Choices found={found} /><Knobs found={found} /></div>
    {type === 'synth' && <Oscillators found={found} />}
  </Card>
}

function Oscillators({ found }: { found: Found }) {
  const list = (found.value as Obj).oscillators === undefined ? [{ id: 'main', wave: 'saw' }] : objects((found.value as Obj).oscillators)
  const add = () => {
    const id = fresh([...list.map(idOf), ...Object.keys(studio.state.catalogue!.sources.synth)], 'wave')
    // The standard wave is not written in the project until it gets company.
    const written = (found.value as Obj).oscillators !== undefined
    studio.edit(`Added a wave to ${wordsOf(found)}`, written ? [{ op: 'add', to: `${found.at}/oscillators`, item: { id, wave: 'saw', level_db: -6 } }] : [{ op: 'set', at: `${found.at}/oscillators`, value: [...list, { id, wave: 'saw', level_db: -6 }] }])
  }
  return <div className="oscillators">
    {list.map(o => <Oscillator key={idOf(o)} at={`${found.at}/${idOf(o)}`} last={list.length === 1} />)}
    {list.length < 4 && <button className="add" title="Add a wave" aria-label="Add a wave" onClick={add}><Icon name="plus" /></button>}
  </div>
}
function Oscillator({ at, last }: { at: string; last: boolean }) {
  const found = useFound(at)
  if (!found) return null
  return <div className="part"><header><b className="cut">{found.name}</b><Choices found={found} />
    {!last && <button className="button quiet small" aria-label={`Remove ${found.name}`} title="Remove" onClick={() => studio.edit(`Removed ${wordsOf(found)}`, [{ op: 'remove', at }])}><Icon name="close" size={11} /></button>}
  </header><Knobs found={found} /></div>
}

// ---- Effects

const families = [
  { title: 'Tone', types: ['equaliser', 'lowpass', 'highpass', 'bandpass', 'saturator'] }, { title: 'Level', types: ['compressor', 'limiter'] },
  { title: 'Space', types: ['reverb', 'echo', 'width'] },
]
export function chooseEffect(place: Element, layer: string, before?: string) {
  const catalogue = studio.state.catalogue!, known = new Set(families.flatMap(f => f.types)), more = Object.keys(catalogue.effects).filter(t => !known.has(t))
  const groups = [...families, ...(more.length ? [{ title: 'More', types: more }] : [])]
  openMenu(place, groups.flatMap((g): MenuItem[] => [{ title: g.title }, ...g.types.filter(t => catalogue.effects[t]).map(type => ({ label: title(type), run: () => {
    const { ops, at } = addEffect(project(), catalogue, layer, type, before)
    studio.edit(`Added ${/^[aeiou]/.test(type) ? 'an' : 'a'} ${title(type).toLowerCase()} to ${nameAt(layer)}`, ops)
    studio.select({ layer, setting: null, items: [] })
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`[data-card="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })))
  } }))]).concat(pluginEffects(place, layer)), 'Add an effect')
}
// Plugins can only stand right behind a plugin or a recording, because the studio PC plays them together, ahead of time.
function pluginEffects(place: Element, layer: string): MenuItem[] {
  const source = resolve(project(), studio.state.catalogue!, `${layer}/source`)?.value as Obj | undefined
  if (source?.type !== 'plugin' && !(source?.type === 'file' && Object.keys(source).every(k => k === 'type' || k === 'file'))) return []
  return pluginItems(place, 'effect', p => {
    const said = `Added ${p.name} to ${nameAt(layer)}`, plugin = pluginOf(p, objects(source.plugins))
    studio.edit(said, source.type === 'plugin' ? [{ op: 'add', to: `${layer}/source/plugins`, item: plugin }]
      : [{ op: 'set', at: `${layer}/source`, value: { type: 'plugin', file: source.file!, plugins: [plugin] } }])
    studio.select({ layer, setting: null, items: [] })
    return `${layer}/source/${idOf(plugin)}`
  })
}

// An effect that is dropped goes before this one, or to the end. With Alt, the first one stays where it was.
export function useEffectDrop(place: React.RefObject<Element | null>, layer: string, before?: string) {
  useDrop(place, {
    accepts: what => what.kind === 'effect',
    over: (what, e) => `${e.altKey ? 'Copy' : 'Move'} it ${before ? `before ${nameAt(join(layer, before))}` : `to ${nameAt(layer)}`}${what.kind === 'effect' && !e.altKey ? '. Alt copies it.' : ''}`,
    drop: (what: Carried, e) => {
      if (what.kind !== 'effect') return
      const name = nameAt(what.at), ops = moveEffect(project(), studio.state.catalogue!, what.at, layer, before, e.altKey)
      if (ops.length) studio.edit(`${e.altKey ? 'Copied' : 'Moved'} ${name} to ${nameAt(layer)}`, ops)
    },
  })
}

export function EffectCard({ at }: { at: string }) {
  const found = useFound(at), card = useRef<HTMLElement>(null)
  useEffectDrop(card, found?.layer ?? '', lastOf(at))
  if (!found) return null
  const effect = found.value as Obj, type = String(effect.type), off = effect.bypass === true
  return <section ref={card} className="card effect" data-card={at} data-off={off || undefined}>
    <header>
      <Power found={found} />
      <h3 className="grab grow" title="Drag to move it. Alt copies it." onPointerDown={e => { if (!e.button) startDrag(e, { kind: 'effect', at }, { label: found.name }) }}>{found.name}</h3>
      <button className="button quiet small" aria-label={`Remove ${found.name}`} title="Remove" onClick={() => { studio.select({ setting: null }); studio.edit(`Removed ${wordsOf(found)}`, [{ op: 'remove', at }]) }}><Icon name="close" size={11} /></button>
    </header>
    <div className="body">
      {hasGraph(type) && <EffectGraph found={found} width={type === 'equaliser' ? 280 : 168} />}
      <div className="stack"><Choices found={found} /><Knobs found={found} /></div>
      {type === 'equaliser' && <div className="oscillators">{objects(effect.bands).map(b => <Oscillator key={idOf(b)} at={`${at}/${idOf(b)}`} last={false} />)}</div>}
    </div>
  </section>
}

export function AddEffect({ layer, before }: { layer: string; before?: string }) {
  const place = useRef<HTMLButtonElement>(null)
  useEffectDrop(place, layer, before)
  return <button ref={place} className="add" title="Add an effect here" aria-label="Add an effect here" aria-haspopup="menu" onClick={e => chooseEffect(e.currentTarget, layer, before)}><Icon name="plus" /></button>
}

// ---- Where the sound goes

export function chooseSend(place: Element, at: string) {
  const rows = sendTargets(project(), at)
  if (!rows.length) return studio.tell('There is no other track to send to. Add a bus on the timeline first.')
  openMenu(place, [{ title: 'Send to' }, ...layerItems(rows.map(r => ({ ...r, depth: 0 })), to => studio.edit(`Sent ${nameAt(at)} to ${nameAt(to)}`, addSend(project(), studio.state.catalogue!, at, to)))], 'Send to')
}

export function OutputCard({ found }: { found: Found }) {
  const layer = found.value as Obj, master = found.at === 'master', sends = objects(layer.sends)
  return <Card name={<h3>Output</h3>}>
    <div className="stack">
      {!master && <div className="choices"><Start found={found} /><Choices found={found} /></div>}
      <div className="knobs"><Setting at={`${found.at}/level_db`} /><Setting at={`${found.at}/pan`} /></div>
    </div>
    {sends.map(s => <SendPart key={idOf(s)} at={`${found.at}/${idOf(s)}`} />)}
    {!master && <button className="button" aria-haspopup="menu" onClick={e => chooseSend(e.currentTarget, found.at)}><Icon name="plus" size={11} />Send</button>}
  </Card>
}
function SendPart({ at }: { at: string }) {
  const found = useFound(at)
  if (!found) return null
  const to = String((found.value as Obj).to)
  return <div className="part"><header><b className="cut" title={to}>To {nameAt(to)}</b>
    <button className="button quiet small" aria-label={`Stop sending to ${nameAt(to)}`} title="Remove" onClick={() => studio.edit(`Stopped sending ${nameAt(found.layer)} to ${nameAt(to)}`, [{ op: 'remove', at }])}><Icon name="close" size={11} /></button></header>
    <Choices found={found} /><Setting at={`${at}/level_db`} />
  </div>
}
function Start({ found }: { found: Found }) {
  const [typing, setTyping] = useState(false), start = Number((found.value as Obj).start ?? 0)
  if (typing) return <Typed start={String(start)} label="Starts after, in seconds" done={text => {
    setTyping(false)
    const s = text === undefined ? NaN : parseFloat(text.replace(',', '.')) * (/ms/.test(text) ? 0.001 : 1)
    if (Number.isFinite(s) && s !== start) studio.edit(`${found.name} starts after ${s} s`, [{ op: 'set', at: `${found.at}/start`, value: s }])
  }} />
  return <button className="button small" title="How long this layer waits before it starts. Click to type." onClick={() => setTyping(true)}>Starts after {start < 1 && start > -1 ? `${Math.round(start * 1000)} ms` : `${start} s`}</button>
}
