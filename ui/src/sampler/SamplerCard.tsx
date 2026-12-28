// The sampler of a layer: its groups, the recordings on the keys, and what the chosen recording and the chosen group do.
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { facts } from '../../../server/src/instruments/groups.ts'
import { spread } from '../../../server/src/instruments/wavs.ts'
import { Icon } from '../controls/Icon.tsx'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { Setting, Typed } from '../controls/Setting.tsx'
import { useFound } from '../controls/useFound.ts'
import { pull } from '../core/drag.ts'
import { studio } from '../core/studio.ts'
import { pitchName, pitchOf } from '../notes/notes.ts'
import { type Found, title } from '../sound/address.ts'
import { Choices } from '../sound/Choices.tsx'
import { flip, fresh } from '../sound/edits.ts'
import { sourceItems } from '../sound/sources.ts'
import { idOf, isObj, type Json, objects, type Obj, type Op } from '../sound/types.ts'
import { wordsOf } from '../sound/words.ts'
import { keepSound } from '../timeline/recordings.ts'
import { black, type Box, boxesOf, boxOf, firstLoop, peaksOf, pulled, quiet, shown, type Side, under, type Wave, written } from './zones.ts'
import './sampler.css'

const nameOf = (x: Obj) => String(x.name ?? title(idOf(x)))
const parts: { title: string; when?: (g: Obj) => boolean; settings: string[] }[] = [
  { title: 'Level', settings: ['level_db', 'pan', 'pitch', 'velocity_amount', 'key_tracking', 'start_s'] },
  { title: 'Envelope', settings: ['attack_s', 'hold_s', 'decay_s', 'sustain', 'release_s', 'held_decay_db'] },
  { title: 'Filter', when: g => !!g.filter && g.filter !== 'none', settings: ['cutoff_hz', 'resonance', 'filter_octaves', 'filter_velocity', 'filter_tracking', 'filter_attack_s', 'filter_decay_s', 'filter_sustain', 'filter_release_s'] },
  { title: 'Time', when: g => !!g.mode && g.mode !== 'resample', settings: ['speed', 'grain_ms', 'scatter_ms'] },
]

export function SamplerCard({ found, at }: { found: Found; at: string }) {
  const source = found.value as Obj, groups = objects(source.groups), [chosen, setChosen] = useState(''), [zones, setZones] = useState<string[]>([])
  const group = groups.find(g => idOf(g) === chosen) ?? groups.find(g => !g.mute) ?? groups[0], where = group && `${found.at}/${idOf(group)}`, inside = useFound(where ?? '')
  const picked = group ? objects(group.zones).filter(z => zones.includes(idOf(z))) : []
  const choose = (id: string) => { setChosen(id); setZones([]) }
  const add = () => {
    const id = fresh([...groups.map(idOf), ...Object.keys(studio.state.catalogue!.sources.sampler ?? {})], 'group')
    studio.edit(`Added a group to ${wordsOf(found)}`, [groups.length ? { op: 'add', to: `${found.at}/groups`, item: { id, zones: [] } } : { op: 'set', at: `${found.at}/groups`, value: [{ id, zones: [] }] }])
    choose(id)
    return id
  }
  return <section className="card sampler">
    <header>
      <button className="kind" aria-haspopup="menu" title="Make this sound with something else" onClick={e => openMenu(e.currentTarget, sourceItems(e.currentTarget, at, source), 'Source')}>{found.name}<Icon name="open" size={9} /></button>
      <Choices found={found} />
    </header>
    <div className="body">
      <div className="groups">
        <div className="lines" role="listbox" aria-label="Groups">{groups.map(g => <GroupLine key={idOf(g)} group={g} at={`${found.at}/${idOf(g)}`} on={g === group} last={groups.length === 1} choose={() => choose(idOf(g))} />)}</div>
        <button className="button small" onClick={add}><Icon name="plus" size={11} />Group</button>
      </div>
      {group && where && <KeyMap key={where} at={where} group={group} picked={zones} pick={setZones} />}
      {!group && <p className="note soft">Add a group, and drop recordings on its keys.</p>}
      {where && picked.length > 0 && <ZoneCard key={`${where}/${idOf(picked[0]!)}`} at={where} zones={picked} done={() => setZones([])} />}
      {inside && <><div className="ways-of"><Choices found={inside} /></div>
        <div className="parts">{parts.filter(p => !p.when || p.when(group!)).map(p => <div key={p.title} className="part"><header><b>{p.title}</b></header><div className="knobs two">{p.settings.map(s => <Setting key={s} at={`${where}/${s}`} />)}</div></div>)}</div>
      </>}
      <div className="part"><header><b>All groups</b></header><div className="knobs two">{['pitch', ...(source.voicing && source.voicing !== 'poly' ? ['glide_s'] : []), ...(source.voicing === 'legato' ? ['legato_fade_s', 'legato_skip_s'] : [])].map(s => <Setting key={s} at={`${found.at}/${s}`} />)}</div></div>
    </div>
  </section>
}

function GroupLine({ group, at, on, last, choose }: { group: Obj; at: string; on: boolean; last: boolean; choose: () => void }) {
  const [typing, setTyping] = useState<'name' | 'key' | null>(null), name = nameOf(group), key = group.switch as number | string | undefined
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => { if (on) line.current!.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [on])
  const more: MenuItem[] = [
    { label: 'Rename', run: () => setTyping('name') },
    { label: 'Key that chooses it…', hint: key === undefined ? 'none' : pitchName(pitchOf(key)), run: () => setTyping('key') },
    ...(key === undefined ? [] : [{ label: 'Play it always', run: () => studio.edit(`${name} always plays`, [{ op: 'unset', at: `${at}/switch` }]) }]),
    ...(last ? [] : ['-' as const, { label: 'Remove', run: () => studio.edit(`Removed the group ${name}`, [{ op: 'remove', at }]) }]),
  ]
  const typed = (text?: string) => {
    const what = typing
    setTyping(null)
    if (!text?.trim()) return
    if (what === 'name') return text.trim() !== name && studio.edit(`Renamed ${name} to ${text.trim()}`, [{ op: 'set', at: `${at}/name`, value: text.trim() }])
    const k = keyIn(text)
    if (k === undefined) studio.tell('Type a key such as C1, or its number'); else studio.edit(`${pitchName(k)} chooses ${name}`, [{ op: 'set', at: `${at}/switch`, value: pitchName(k) }])
  }
  return <div ref={line} className="group-line" data-off={group.mute === true || undefined} aria-selected={on} role="option">
    {typing ? <Typed start={typing === 'name' ? name : key === undefined ? 'C1' : pitchName(pitchOf(key))} label={typing === 'name' ? 'Name' : 'Key'} done={typed} />
      : <button className="name cut" onClick={choose} onDoubleClick={() => setTyping('name')} title={name}>{name}</button>}
    {key !== undefined && !typing && <kbd title="The key that chooses it">{pitchName(pitchOf(key))}</kbd>}
    <span className="switches"><button aria-pressed={group.mute === true} aria-label={`Mute ${name}`} title="Mute" data-what="mute" onClick={() => studio.edit(`${group.mute ? 'End mute' : 'Mute'} ${name}`, [flip(at, 'mute', !group.mute)])}>M</button></span>
    <button className="button quiet small" aria-haspopup="menu" aria-label={`More for ${name}`} onClick={e => openMenu(e.currentTarget, more, `More for ${name}`)}>•••</button>
  </div>
}
function keyIn(text: string): number | undefined {
  try { const k = /^\s*\d+\s*$/.test(text) ? Number(text) : Math.round(pitchOf(text.trim())); return k >= 0 && k < 128 ? k : undefined } catch { return undefined }
}

// ---- The recordings on the keys

const wide = 6.5, high = 132, keyboard = 34, edge = 4
function KeyMap({ at, group, picked, pick }: { at: string; group: Obj; picked: string[]; pick: (ids: string[]) => void }) {
  const boxes = useMemo(() => boxesOf(group), [group]), [low, top] = shown(boxes), width = (top - low + 1) * wide, area = useRef<SVGSVGElement>(null)
  const [over, setOver] = useState(false), [down, setDown] = useState<number>()
  const x = (key: number) => (key - low) * wide, y = (v: number) => (1 - v) * high
  const spot = (e: { clientX: number; clientY: number }) => { const r = area.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, key: Math.floor((e.clientX - r.left) / wide) + low, velocity: 1 - (e.clientY - r.top) / high } }
  const side = (b: Box, p: { x: number; y: number }): Side => {
    const [l, r, t, o] = [p.x - x(b.low), x(b.high + 1) - p.x, p.y - y(b.loud), y(b.soft) - p.y], near = Math.min(l, r, t, o)
    return near > edge || (r + l < 3 * edge && near !== t && near !== o) ? 'body' : near === l ? 'low' : near === r ? 'high' : near === t ? 'loud' : 'soft'
  }
  const cursor = (e: PointerEvent) => {
    const p = spot(e), b = under(boxes.filter(b => picked.includes(b.id)), p.key, p.velocity)[0], s = b && side(b, p)
    area.current!.style.cursor = !s ? '' : s === 'body' ? 'grab' : s === 'low' || s === 'high' ? 'ew-resize' : 'ns-resize'
  }
  const hold = (e: PointerEvent) => {
    if (e.button) return
    const p = spot(e)
    if (p.y > high) return play(e)
    const here = under(boxes, p.key, p.velocity), had = here.find(b => picked.includes(b.id)), b = had ?? here[0]
    if (!b) return pick([])
    if (e.shiftKey) return pick(picked.includes(b.id) ? picked.filter(i => i !== b.id) : [...picked, b.id])
    const all = had ? picked : [b.id], was = boxes.filter(b => all.includes(b.id)), what = had ? side(b, p) : 'body', gesture = studio.gesture()
    if (!had) pick(all)
    let ops: Op[] = []
    pull(e, {
      move: (dx, dy, e) => { gesture.update(ops = written(at, was, pulled(was, what, dx / wide, e.shiftKey && what === 'body' ? 0 : -dy / high))) },
      end: moved => {
        if (moved && ops.length) return gesture.commit(was.length > 1 ? `Moved ${was.length} recordings` : `${what === 'body' ? 'Moved' : 'Changed the range of'} ${b.id}`)
        gesture.cancel()
        // A click on zones that lie over each other goes from one to the next, and lets it be heard.
        const next = moved ? b : had ? here[(here.indexOf(had) + 1) % here.length]! : b
        if (!moved) { pick([next.id]); studio.strike(`${at}/${next.id}`, next.root, 0.8, 1.5) }
      },
      cancel: () => gesture.cancel(),
    })
  }
  // The keys play the group. Further down they are louder.
  const play = (e: PointerEvent) => {
    let key = -1, stop = () => {}
    const go = (e: { clientX: number; clientY: number }) => { const p = spot(e); if (p.key === key || p.key < low || p.key > top) return; stop(); key = p.key; setDown(key); stop = studio.strike(at, key, Math.min(1, Math.max(0.15, (p.y - high) / keyboard)), 6) }
    const end = () => { stop(); setDown(undefined) }
    go(e)
    pull(e, { move: (_x, _y, e) => go(e), end, cancel: end })
  }
  const keys = (e: React.KeyboardEvent) => {
    if (!picked.length) return
    const was = boxes.filter(b => picked.includes(b.id)), by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1 / 127], ArrowDown: [0, -1 / 127] }[e.key]
    if (by) studio.edit('Moved a recording', written(at, was, pulled(was, 'body', by[0]! * (e.shiftKey ? 12 : 1), by[1]!)))
    else if (e.key === 'Backspace' || e.key === 'Delete') { studio.edit(`Removed ${was.length > 1 ? `${was.length} recordings` : was[0]!.id}`, was.map(b => ({ op: 'remove', at: `${at}/${b.id}` }))); pick([]) }
    else if (e.key === 'Escape') pick([]); else return
    e.preventDefault(); e.stopPropagation()
  }
  return <div className="map">
    <svg ref={area} width={width} height={high + keyboard} data-over={over || undefined} tabIndex={0} role="application" aria-label={`Recordings of ${nameOf(group)} on the keys`} onPointerDown={hold} onPointerMove={cursor} onKeyDown={keys}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); void takeIn([...e.dataTransfer.files], at, group, spot(e).key).then(pick) }}>
      <rect className="ground" width={width} height={high} />
      {Array.from({ length: top - low + 1 }, (_, i) => low + i).map(k => <g key={k}>{k % 12 === 0 && <line className="octave" x1={x(k)} x2={x(k)} y1={0} y2={high} />}
        <rect className={black(k) ? 'black' : 'white'} data-down={k === down || undefined} x={x(k)} y={high + 1} width={wide} height={black(k) ? 19 : keyboard - 1} />{k % 12 === 0 && <text x={x(k) + 1} y={high + keyboard - 3}>{pitchName(k)}</text>}</g>)}
      {[...boxes].sort((a, b) => Number(picked.includes(a.id)) - Number(picked.includes(b.id))).map(b => <g key={b.id} className="zone" aria-selected={picked.includes(b.id)}>
        <rect x={x(Math.max(b.low, low)) + 0.5} y={y(b.loud) + 0.5} width={Math.max(2, x(Math.min(b.high, top) + 1) - x(Math.max(b.low, low)) - 1)} height={Math.max(2, y(b.soft) - y(b.loud) - 1)} rx={2} />
        {b.root >= low && b.root <= top && b.root >= b.low && b.root <= b.high && <circle cx={x(Math.round(b.root)) + wide / 2} cy={y(b.soft) - Math.min(5, (y(b.soft) - y(b.loud)) / 2)} r={1.7} />}</g>)}
    </svg>
    {!boxes.length && <p className="empty">Drop recordings here</p>}
  </div>
}

// Keeps recordings in the project and spreads them over the keys, by the notes in their names, or from the key they were dropped on.
async function takeIn(files: File[], at: string, group: Obj, key: number): Promise<string[]> {
  try {
    const list = []
    for (const file of files) {
      studio.tell(`Reading ${file.name}…`)
      const kept = await keepSound(file)
      list.push({ name: file.name, file: kept.file, facts: await facts(await (await fetch(`/files/${studio.state.id}/${kept.file}`)).blob(), file.name).catch(() => ({ frames: 0, rate: 48000 })) })
    }
    const used = objects(group.zones).map(idOf), byName = new Map(list.map(l => [l.name, l.file]))
    const zones = spread(list, Math.min(key, 128 - list.length)).map(z => { const id = fresh(used, idOf(z)); used.push(id); return { ...z, id, file: byName.get(String(z.file))! } as Obj })
    studio.edit(`Added ${zones.length === 1 ? 'a recording' : `${zones.length} recordings`} to ${nameOf(group)}`, group.zones ? zones.map(item => ({ op: 'add', to: `${at}/zones`, item })) : [{ op: 'set', at: `${at}/zones`, value: zones }])
    studio.tell(null)
    return zones.map(idOf)
  } catch (e) { studio.tell((e as Error).message); return [] }
}

// ---- One recording, or what several have in common

const waves = new Map<string, Promise<Wave>>()
function waveOf(file: string): Promise<Wave> {
  const place = file.startsWith('library/') ? `/files/${file}` : `/files/${studio.state.id}/${file}`
  const known = waves.get(place)
  if (known) return known
  const made = (async () => {
    const r = await fetch(place, { cache: 'force-cache' })
    if (!r.ok) throw new Error(`${file} can't be read`)
    const blob = await r.blob(), { frames, rate } = await facts(blob, file), sound = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await blob.arrayBuffer()), first = sound.getChannelData(0)
    return { frames, rate, sound: first, peaks: peaksOf(first, wavePixels * 2) }
  })()
  waves.set(place, made)
  made.catch(() => waves.delete(place))
  if (waves.size > 12) waves.delete(waves.keys().next().value!)
  return made
}

const wavePixels = 384, waveHigh = 74
function ZoneCard({ at, zones, done }: { at: string; zones: Obj[]; done: () => void }) {
  const zone = zones[0]!, where = `${at}/${idOf(zone)}`, box = boxOf(zone), said = zones.length > 1 ? `${zones.length} recordings` : idOf(zone), file = String(zone.file), [wave, setWave] = useState<Wave>()
  useEffect(() => { let here = true; waveOf(file).then(w => { if (here) setWave(w) }, e => studio.tell((e as Error).message)); return () => { here = false } }, [file])
  // A number that is typed goes to every chosen recording.
  const all = (name: string, value: Json | undefined, words: string) => studio.edit(`${words} of ${said}`, zones.map(z => value === undefined ? { op: 'unset', at: `${at}/${idOf(z)}/${name}` } : { op: 'set', at: `${at}/${idOf(z)}/${name}`, value }))
  const range = (name: 'keys' | 'velocities', i: 0 | 1, value: number) => {
    const was = zones.map(boxOf), now = was.map(b => {
      const n = { ...b }
      if (name === 'keys') { if (i) n.high = value; else n.low = value } else if (i) n.loud = value; else n.soft = value
      return n
    })
    if (now.some(b => b.low > b.high || b.soft >= b.loud)) return studio.tell('The first has to be below the second')
    studio.edit(`Changed the range of ${said}`, written(at, was, now))
  }
  const steps = (v: number) => String(Math.round(v * 127)), number = (name: string, fallback = 0) => (typeof zone[name] === 'number' ? zone[name] as number : fallback)
  const real = (low: number, high: number) => (text: string) => { const n = Number(text.replace(',', '.').replace('−', '-').replace(/[^\d.-]/g, '')); return text.trim() && Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : undefined }
  return <div className="zone-card">
    <header><b className="cut" title={file}>{zones.length > 1 ? said : String(zone.name ?? said)}</b><span className="soft cut">{zones.length === 1 && file.split('/').at(-1)}</span><span className="grow" />
      <button className="button quiet small" aria-label="Close the recording" title="Close" onClick={done}><Icon name="close" size={11} /></button></header>
    {zones.length === 1 && (wave ? <WaveView at={where} zone={zone} wave={wave} /> : <div className="wave waits" />)}
    <div className="fields">
      <Field name="Root" value={pitchName(box.root) + cents(box.root)} read={t => keyIn(t) ?? real(0, 127)(t)} set={v => all('root', v, 'Root')} />
      <span className="range"><Field name="Keys" value={pitchName(box.low)} read={keyIn} set={v => range('keys', 0, v)} /><Field name="to" value={pitchName(box.high)} read={keyIn} set={v => range('keys', 1, v)} /></span>
      <span className="range"><Field name="Velocity" value={steps(box.soft)} read={real(0, 127)} set={v => range('velocities', 0, v / 127)} /><Field name="to" value={steps(box.loud)} read={real(0, 127)} set={v => range('velocities', 1, v / 127)} /></span>
      <Field name="Level" value={`${number('level_db')} dB`} read={real(-120, 48)} set={v => all('level_db', v, 'Level')} />
      <Field name="Tune" value={`${number('tune')} st`} read={real(-96, 96)} set={v => all('tune', v, 'Tuning')} />
      <Field name="Pan" value={String(number('pan'))} read={real(-1, 1)} set={v => all('pan', v, 'Position')} />
      <Field name="Take" value={number('round') ? String(number('round')) : 'all'} read={real(0, 128)} set={v => all('round', Math.round(v) || undefined, 'Take')} />
      <button className="button small" aria-pressed={zone.reverse === true} onClick={() => all('reverse', zone.reverse ? undefined : true, 'Direction')}>Backwards</button>
      {zones.length === 1 && wave && <LoopTools at={where} zone={zone} wave={wave} />}
    </div>
  </div>
}
const cents = (root: number) => { const c = Math.round((root - Math.round(root)) * 100); return c ? ` ${c > 0 ? '+' : '−'}${Math.abs(c)}` : '' }

function Field({ name, value, read, set }: { name: string; value: string; read: (text: string) => number | undefined; set: (v: number) => void }) {
  const [typing, setTyping] = useState(false)
  return <span className="field-of"><span className="soft">{name}</span>{typing ? <Typed start={value} label={name} done={text => {
    setTyping(false)
    if (text === undefined || text === value) return
    const v = read(text)
    if (v === undefined) studio.tell(`“${text}” can't be read as ${name === 'to' ? 'the end of a range' : name.toLowerCase()}`); else set(v)
  }} /> : <button className="button small" title="Click to type" aria-label={`${name} ${value}`} onClick={() => setTyping(true)}>{value}</button>}</span>
}

type Points = { start: number; end: number; from: number; to: number }
function WaveView({ at, zone, wave }: { at: string; zone: Obj; wave: Wave }) {
  const area = useRef<SVGSVGElement>(null), loop = isObj(zone.loop) ? zone.loop : undefined, last = wave.frames, id = idOf(zone)
  const now: Points = { start: Number(zone.start ?? 0), end: Number(zone.end || last), from: Number(loop?.from ?? 0), to: Number(loop?.to ?? 0) }, x = (frame: number) => frame / last * wavePixels, fade = Number(loop?.crossfade ?? 0)
  const line = useMemo(() => { const loud = Math.max(0.001, ...wave.peaks), h = waveHigh / 2 - 2, step = wavePixels / wave.peaks.length, up = [...wave.peaks].map((p, i) => `${(i * step).toFixed(1)} ${(waveHigh / 2 - p / loud * h).toFixed(1)}`), down = [...wave.peaks].map((p, i) => `${(i * step).toFixed(1)} ${(waveHigh / 2 + p / loud * h).toFixed(1)}`).reverse(); return `M${up.join('L')}L${down.join('L')}Z` }, [wave])
  const ops = (what: keyof Points, frame: number): Op[] => {
    const place = quiet(wave.sound, Math.round(frame / last * wave.sound.length))
    const f = Math.round(place / wave.sound.length * last)
    if (what === 'start') return [{ op: 'set', at: `${at}/start`, value: Math.min(Math.max(0, f), now.end - 2) }]
    if (what === 'end') return frame >= last - last / wavePixels ? (zone.end ? [{ op: 'unset', at: `${at}/end` }] : []) : [{ op: 'set', at: `${at}/end`, value: Math.max(f, now.start + 2) }]
    const from = what === 'from' ? Math.max(0, Math.min(f, now.to - 2)) : now.from, to = what === 'to' ? Math.min(last, Math.max(f, now.from + 2)) : now.to
    return [{ op: 'set', at: `${at}/loop`, value: { ...loop, from, to, ...(fade ? { crossfade: Math.min(fade, from, Math.floor((to - from) / 2)) } : {}) } }]
  }
  const hold = (e: PointerEvent) => {
    if (e.button) return
    const p = e.clientX - area.current!.getBoundingClientRect().left, near = (['from', 'to', 'start', 'end'] as const).filter(k => loop || k === 'start' || k === 'end').map(k => ({ k, d: Math.abs(x(now[k]) - p) })).sort((a, b) => a.d - b.d)[0]!
    if (near.d > 7) return void studio.strike(at, boxOf(zone).root, 0.8, 3)
    const gesture = studio.gesture(), was = now[near.k]
    pull(e, {
      move: (dx, _dy, e) => gesture.update(ops(near.k, was + dx / wavePixels * last * (e.shiftKey ? 0.1 : 1))),
      end: moved => { if (moved) gesture.commit({ start: `Where ${id} starts`, end: `Where ${id} ends`, from: `Loop of ${id}`, to: `Loop of ${id}` }[near.k]); else gesture.cancel() },
      cancel: () => gesture.cancel(),
    })
  }
  return <svg ref={area} className="wave" width={wavePixels} height={waveHigh} onPointerDown={hold} role="img" aria-label={`${id}, ${(last / wave.rate).toFixed(1)} seconds`}>
    <title>Click to hear it. Drag the lines to change where it starts, ends and loops. Shift goes slower.</title>
    {loop && <rect className="loop" x={x(now.from)} width={Math.max(1, x(now.to) - x(now.from))} height={waveHigh} />}
    <path d={line} />
    {loop && fade > 0 && <path className="fade" d={`M${x(now.to - fade)} 0L${x(now.to)} ${waveHigh}`} />}
    <rect className="away" width={Math.max(0, x(now.start))} height={waveHigh} /><rect className="away" x={x(now.end)} width={Math.max(0, wavePixels - x(now.end))} height={waveHigh} />
    {(['start', 'end'] as const).map(k => <line key={k} x1={Math.min(wavePixels - 1, Math.max(1, x(now[k])))} x2={Math.min(wavePixels - 1, Math.max(1, x(now[k])))} y2={waveHigh} />)}
    {loop && (['from', 'to'] as const).map(k => <line key={k} className="turns" x1={x(now[k])} x2={x(now[k])} y2={waveHigh} />)}
  </svg>
}

function LoopTools({ at, zone, wave }: { at: string; zone: Obj; wave: Wave }) {
  const loop = isObj(zone.loop) ? zone.loop : undefined, id = idOf(zone), put = (more: Obj, said: string) => studio.edit(`${said} of ${id}`, [{ op: 'set', at: `${at}/loop`, value: { ...loop, ...more } }])
  if (!loop) return <button className="button small" title="Repeat a part of it while the key is held" onClick={() => put(firstLoop(wave.sound, wave.rate, Number(zone.start ?? 0), Number(zone.end || wave.sound.length)), 'Loop')}>Loop</button>
  const longest = Math.floor(Math.min(Number(loop.from), (Number(loop.to) - Number(loop.from)) / 2) / wave.rate * 1000)
  return <>
    <button className="button small" aria-pressed onClick={() => studio.edit(`No loop in ${id}`, [{ op: 'unset', at: `${at}/loop` }])}>Loop</button>
    <Field name="Crossfade" value={`${Math.round(Number(loop.crossfade ?? 0) / wave.rate * 1000)} ms`} read={t => { const n = parseFloat(t.replace(',', '.')); return Number.isFinite(n) ? Math.min(longest, Math.max(0, n)) : undefined }} set={v => put({ crossfade: Math.round(v / 1000 * wave.rate) }, 'Crossfade')} />
    <button className="button small" aria-pressed={loop.alternate === true} title="Forwards and then backwards" onClick={() => put({ alternate: !loop.alternate }, 'Loop')}>To and fro</button>
    <button className="button small" aria-pressed={loop.until_release === true} title="Plays on to its end when the key is let go" onClick={() => put({ until_release: !loop.until_release }, 'Loop')}>Until let go</button>
  </>
}
