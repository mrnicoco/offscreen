// What moves one setting: its automation and its modulators. A modulator has settings too, and each opens a column of its own.
import { useMemo, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { format, parse } from '../controls/scale.ts'
import { Setting, Typed } from '../controls/Setting.tsx'
import { setTo } from '../controls/turn.ts'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import { Tempo } from '../core/time.ts'
import type { Obj as Plain, Signal } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Found, resolve, settingsOf } from './address.ts'
import { Choices, layerItems, nameAt, Power, project, signalName } from './Choices.tsx'
import { CurveLane, CurveTools } from './CurveLane.tsx'
import { addMovement, listenTargets, type Movement, movements, ofNotes, setCurve, setSpeed } from './edits.ts'
import { baseOf, curveOf, everyOf, isMoved, modulatorsOf } from './evaluate.ts'
import { Scope, Wavelet } from './Scope.tsx'
import { idOf } from './types.ts'
import { wordsOf } from './words.ts'

const parentOf = (found: Found) => found.trail.filter(s => s.kind === 'setting').at(-2)?.at ?? null

function move(found: Found, type: Movement, { track, signal }: { track?: string; signal?: Signal } = {}) {
  const { ops } = addMovement(found, type, { track, signal: signal?.id })
  const note = ofNotes.find(n => n.type === type)
  if (note) return studio.edit(`${wordsOf(found)} follows ${note.said}`, ops)
  studio.edit(`Added ${type === 'lfo' ? 'an LFO' : type === 'envelope' ? 'an envelope' : type === 'random' ? 'a random movement' : type === 'signal' ? `${signalName(signal!)} of the film` : `a follower of ${nameAt(track!)}`} to ${wordsOf(found)}`, ops)
}
const inGroup = (found: Found) => found.trail.some(s => s.kind === 'group')
const isParameter = (found: Found) => found.trail.some(s => s.kind === 'plugin')

function ways(found: Found): { label: string; go: (place: Element) => void }[] {
  const out: { label: string; go: (place: Element) => void }[] = movements.filter(m => m.type !== 'follow' && m.type !== 'signal').map(m => ({ label: m.name, go: () => move(found, m.type) }))
  if (inGroup(found)) out.push(...ofNotes.map(m => ({ label: m.name, go: () => move(found, m.type) })))
  // A plugin is played ahead of time, so it can't react to another sound.
  if (!isParameter(found)) out.push({ label: 'A sound', go: place => {
    const rows = listenTargets(project(), found.layer)
    if (!rows.length) return studio.tell('No other sound can be followed from here without going round in a circle')
    openMenu(place, [{ title: 'Follow the level of' }, ...layerItems(rows, track => move(found, 'follow', { track }))], 'Follow a sound')
  } })
  const { catalogue, project: film } = studio.state, signals = film?.signals ?? []
  if (catalogue?.modulators.signal) out.push({ label: 'The film', go: place => {
    if (!signals.length) return studio.tell('Nothing was measured in the film yet')
    openMenu(place, [{ title: 'Follow in the film' }, ...signals.map((signal): MenuItem => ({ label: signalName(signal), run: () => move(found, 'signal', { signal }) }))], 'Follow the film')
  } })
  if (!curveOf(found.value).length) out.push({ label: 'Automation', go: () => studio.edit(`Started the automation of ${wordsOf(found)}`, [setCurve(found.at, [[0, 0]])]) })
  return out
}

export function SettingColumn({ at }: { at: string }) {
  const found = useFound(at), [typing, setTyping] = useState(false)
  if (!found?.spec) return null
  const spec = found.spec, value = baseOf(found.value, spec), moved = isMoved(found.value), mods = modulatorsOf(found.value), curve = curveOf(found.value)
  const above = found.trail.at(-2), shut = () => studio.select({ setting: parentOf(found) })
  return <section className="column" aria-label={`What moves ${wordsOf(found)}`}>
    <header>
      <h3 className="moves">{found.name}</h3>
      {above?.kind === 'modulator' && <span className="cut of">of {above.name}</span>}
      {typing
        ? <Typed start={format(spec, value)} label={found.name} done={text => { setTyping(false); const v = text === undefined ? undefined : parse(spec, text); if (v !== undefined && v !== value) setTo(found, v) }} />
        : <button className="exact" title="Click to type a value" onClick={() => setTyping(true)}>{format(spec, value)}</button>}
      <span className="grow" />
      <button className="button quiet small" title={`${at}\nThe same address that Claude uses`} onClick={() => navigator.clipboard.writeText(at).then(() => studio.tell('The address is copied'), () => studio.tell(at))}>Copy address</button>
      <button className="button quiet small" aria-label={`Close ${found.name}`} title="Close" onClick={shut}><Icon name="close" size={11} /></button>
    </header>
    <div className="body">
      <div className="overview">
        <Scope at={at} />
        {moved
          ? <button className="button" aria-haspopup="menu" onClick={e => { const place = e.currentTarget; openMenu(place, ways(found).map((w): MenuItem => ({ label: w.label, run: () => w.go(place) })), 'Move it with') }}><Icon name="plus" size={11} />Move it with</button>
          : <><p>Nothing moves it yet. Move it with</p><div className="ways">{ways(found).map(w => <button key={w.label} className="button small" onClick={e => w.go(e.currentTarget)}>{w.label}</button>)}</div></>}
      </div>
      {curve.length > 0 && <Automation found={found} />}
      {mods.map(m => <Modulator key={idOf(m)} at={`${at}/${idOf(m)}`} moves={found} />)}
    </div>
  </section>
}

// The curve beside the knob, zoomed on the time that it uses. The timeline shows the same one over the film.
function Automation({ found }: { found: Found }) {
  const curve = curveOf(found.value), open = useStudio(s => s.lanes.includes(found.at)), film = useStudio(s => s.project?.length_seconds ?? 1)
  const wide = 300, last = curve.at(-1)![0], [seconds, setSeconds] = useState(() => Math.min(film, last > 0 ? last * 1.25 : 4))
  const zoom = (by: number) => setSeconds(Math.min(film, Math.max(0.02, seconds * by)))
  return <div className="mover">
    <header><b>Automation</b><span className="grow" />
      <button className="button quiet small" aria-label="Show less time" title="Show less time" onClick={() => zoom(0.5)}>+</button><span className="soft">{seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${Number(seconds.toPrecision(3))} s`}</span><button className="button quiet small" aria-label="Show more time" title="Show more time" onClick={() => zoom(2)}>−</button>
      <button className="button quiet small" aria-pressed={open} title="Show it on the timeline" onClick={() => (open ? studio.closeLane(found.at) : studio.automate(found.at))}>Timeline</button>
      <button className="button quiet small" aria-label="Remove the automation" title="Remove" onClick={() => studio.edit(`Removed the automation of ${wordsOf(found)}`, [setCurve(found.at, [])])}><Icon name="close" size={11} /></button>
    </header>
    <div className="small-lane" style={{ width: wide }}><CurveLane at={found.at} start={0} seconds={seconds} pixelsPerSecond={wide / seconds} height={84} /></div>
    <CurveTools at={found.at} />
  </div>
}

function Modulator({ at, moves }: { at: string; moves: Found }) {
  const found = useFound(at), catalogue = useStudio(s => s.catalogue)
  const settings = useMemo(() => (found && catalogue ? settingsOf(catalogue, found, moves.spec) : []), [found, catalogue, moves.spec])
  if (!found) return null
  const item = found.value as Plain, notes = playsNotes(found)
  const off = item.bypass === true, every = everyOf(item)
  return <div className="mover" data-off={off || undefined}>
    <header>{catalogue?.choices?.modulators && <Power found={found} />}<b>{found.name}</b><Wavelet modulator={item} at={at} /><span className="grow" />
      <button className="button quiet small" aria-label={`Remove ${found.name}`} title="Remove" onClick={() => { studio.edit(`Removed ${found.name} from ${wordsOf(moves)}`, [{ op: 'remove', at }]); studio.select({ setting: moves.at }) }}><Icon name="close" size={11} /></button>
    </header>
    <Choices found={found} only={c => c.name !== 'every_note' || (item.type === 'lfo' ? inGroup(found) : notes) || item.every_note === true}>{item.type === 'lfo' && catalogue?.choices?.modulators && <Speed at={at} item={item} words={wordsOf(found)} />}</Choices>
    <div className="knobs">{settings.filter(s => !every || s.name !== 'rate_hz').map(s => <Setting key={s.name} at={s.at} />)}</div>
  </div>
}

// An LFO turns at its own speed, or in time with the music or the film.
const units = [['seconds', 'Hz'], ['beats', 'Beats'], ['frames', 'Frames']] as const
function Speed({ at, item, words }: { at: string; item: Plain; words: string }) {
  const [typing, setTyping] = useState(false), every = everyOf(item), unit = every?.unit ?? 'seconds'
  const tidy = (n: number) => Number(n.toPrecision(4)), exact = (n: number) => Number(n.toPrecision(10))  // thirds of a beat stay in time
  const set = (unit: (typeof units)[number][0], count: number) => {
    const says = unit === 'seconds' ? `${tidy(count)} times a second` : `every ${tidy(count)} ${count === 1 ? unit.slice(0, -1) : unit}`
    studio.edit(`${words} turns ${says}`, setSpeed(at, item, unit, exact(count)))
  }
  const change = (to: typeof unit) => {
    if (to === unit) return
    const film = studio.state.project!, beat = 60 / new Tempo(film).bpm(studio.now()), frame = 1 / (film.fps ?? 24)
    const rate = typeof item.rate_hz === 'number' ? item.rate_hz : baseOf(item.rate_hz, { initial: 1, low: 0, high: 200, unit: 'Hz' })
    const turn = every ? every.count * (every.unit === 'beats' ? beat : frame) : 1 / Math.max(0.01, rate)  // in seconds
    // Beats go to the nearest half, double and so on, and frames to a whole one.
    set(to, to === 'beats' ? 2 ** Math.max(-4, Math.round(Math.log2(turn / beat))) : to === 'frames' ? Math.max(1, Math.round(turn / frame)) : 1 / turn)
  }
  return <>
    <span className="group" role="group" aria-label="How its speed is counted">{units.map(([u, name]) => <button key={u} className="button small" aria-pressed={u === unit} onClick={() => change(u)}>{name}</button>)}</span>
    {every && (typing
      ? <Typed start={String(every.count)} label={`How many ${unit}`} done={text => { setTyping(false); const [a, b = '1'] = (text ?? '').split('/'), n = Number(a) / Number(b); if (text && Number.isFinite(n) && n > 0 && n !== every.count) set(unit, n) }} />
      : <span className="group count">
        <button className="button small" aria-label="Twice as fast" title="Twice as fast" onClick={() => set(unit, every.count / 2)}>−</button>
        <button className="button small" title="Click to type how long one turn is, such as 1/3" onClick={() => setTyping(true)}>Every {tidy(every.count)}</button>
        <button className="button small" aria-label="Half as fast" title="Half as fast" onClick={() => set(unit, every.count * 2)}>+</button>
      </span>)}
  </>
}

// An envelope can only start again with each note where there are notes.
function playsNotes(found: Found): boolean {
  const layer = resolve(project(), studio.state.catalogue!, found.layer)?.value as Plain | undefined, source = layer?.source as Plain | undefined
  if (layer?.key !== undefined) return found.trail.some(s => s.kind === 'layer') && !found.trail.some(s => s.kind === 'source')
  const plays = ['synth', 'sampler', 'drums', 'plugin'].includes(String(source?.type)), inside = found.trail.some(s => s.kind === 'source')
  return plays && (inside || !Array.isArray(layer?.clips))
}

