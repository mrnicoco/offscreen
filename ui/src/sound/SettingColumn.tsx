// What moves one setting: its automation and its modulators. A modulator has settings too, and each opens a column of its own.
import { useMemo, useState } from 'react'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { format, parse } from '../controls/scale.ts'
import { Setting, Typed } from '../controls/Setting.tsx'
import { setTo } from '../controls/turn.ts'
import { useFound } from '../controls/useFound.ts'
import { studio } from '../core/studio.ts'
import type { Obj as Plain } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { type Found, resolve, settingsOf } from './address.ts'
import { Choices, layerItems, nameAt, project } from './Choices.tsx'
import { CurveLane, CurveTools } from './CurveLane.tsx'
import { addMovement, listenTargets, movements, setCurve } from './edits.ts'
import { baseOf, curveOf, isMoved, modulatorsOf } from './evaluate.ts'
import { Scope, Wavelet } from './Scope.tsx'
import { idOf } from './types.ts'
import { wordsOf } from './words.ts'

const parentOf = (found: Found) => found.trail.filter(s => s.kind === 'setting').at(-2)?.at ?? null

function move(found: Found, type: (typeof movements)[number]['type'], track?: string) {
  const { ops } = addMovement(found, type, track ? { track } : {})
  studio.edit(`Added ${type === 'lfo' ? 'an LFO' : type === 'envelope' ? 'an envelope' : type === 'random' ? 'a random movement' : `a follower of ${nameAt(track!)}`} to ${wordsOf(found)}`, ops)
}
const isParameter = (found: Found) => found.trail.some(s => s.kind === 'plugin')

function ways(found: Found): { label: string; go: (place: Element) => void }[] {
  const out: { label: string; go: (place: Element) => void }[] = movements.filter(m => m.type !== 'follow').map(m => ({ label: m.name, go: () => move(found, m.type) }))
  // A plugin is played ahead of time, so it can't react to another sound.
  if (!isParameter(found)) out.push({ label: 'A sound', go: place => {
    const rows = listenTargets(project(), found.layer)
    if (!rows.length) return studio.tell('No other sound can be followed from here without going round in a circle')
    openMenu(place, [{ title: 'Follow the level of' }, ...layerItems(rows, at => move(found, 'follow', at))], 'Follow a sound')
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
  return <div className="mover">
    <header><b>{found.name}</b><Wavelet modulator={item} at={at} /><span className="grow" />
      <button className="button quiet small" aria-label={`Remove ${found.name}`} title="Remove" onClick={() => { studio.edit(`Removed ${found.name} from ${wordsOf(moves)}`, [{ op: 'remove', at }]); studio.select({ setting: moves.at }) }}><Icon name="close" size={11} /></button>
    </header>
    <Choices found={found} only={c => c.name !== 'every_note' || notes || item.every_note === true} />
    <div className="knobs">{settings.map(s => <Setting key={s.name} at={s.at} />)}</div>
  </div>
}

// An envelope can only start again with each note where there are notes.
function playsNotes(found: Found): boolean {
  const layer = resolve(project(), studio.state.catalogue!, found.layer)?.value as Plain | undefined, source = layer?.source as Plain | undefined
  if (layer?.key !== undefined) return found.trail.some(s => s.kind === 'layer') && !found.trail.some(s => s.kind === 'source')
  const plays = ['synth', 'drums', 'plugin'].includes(String(source?.type)), inside = found.trail.some(s => s.kind === 'source')
  return plays && (inside || !Array.isArray(layer?.clips))
}

