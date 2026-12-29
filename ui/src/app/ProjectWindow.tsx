import { useEffect, useState } from 'react'
import type { Measure } from '../../../server/src/loudness.ts'
import { get } from '../core/server.ts'
import { studio } from '../core/studio.ts'
import type { Obj, Op } from '../core/types.ts'
import { useStudio } from '../core/useStudio.ts'
import { Dialog } from './Dialog.tsx'

const rates = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const meters = [[4, 4], [3, 4], [2, 4], [5, 4], [6, 8], [7, 8], [9, 8], [12, 8]]
const written = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0').replace(/\.?0+$/, m => (m.startsWith('.') ? '' : m))}`
const read = (text: string) => { const m = /^(?:(\d+):)?(\d+(?:[.,]\d+)?)$/.exec(text.trim()); return m ? Number(m[1] ?? 0) * 60 + Number(m[2]!.replace(',', '.')) : undefined }

// The name, length, frames and tempo of the project.
export function ProjectWindow({ close }: { close: () => void }) {
  const project = useStudio(s => s.project!), { tempo, signatures } = project, meter = signatures?.[0]
  const [name, setName] = useState(project.name ?? ''), [length, setLength] = useState(written(project.length_seconds)), [fps, setFps] = useState(project.fps ?? 24), [bpm, setBpm] = useState(String(tempo?.[0]?.bpm ?? 120)), [beats, setBeats] = useState(`${meter?.beats ?? 4}/${meter?.unit ?? 4}`)
  const seconds = read(length), speed = Number(bpm.replace(',', '.')), ok = seconds !== undefined && seconds >= 0.1 && seconds <= 36000 && speed >= 20 && speed <= 400
  const save = () => {
    if (!ok) return
    const ops: Op[] = [], [b, u] = beats.split('/').map(Number)
    if (name.trim() && name.trim() !== project.name) ops.push({ op: 'set', at: 'name', value: name.trim() })
    if (Math.abs(seconds - project.length_seconds) > 0.005) ops.push({ op: 'set', at: 'length_seconds', value: seconds })
    if (fps !== (project.fps ?? 24)) ops.push({ op: 'set', at: 'fps', value: fps })
    if (speed !== (tempo?.[0]?.bpm ?? 120)) ops.push({ op: 'set', at: 'tempo', value: [{ beat: 0, bpm: speed }, ...(tempo ?? []).slice(1)] as unknown as Obj[] })
    if (b !== (meter?.beats ?? 4) || u !== (meter?.unit ?? 4)) ops.push({ op: 'set', at: 'signatures', value: [{ beat: 0, beats: b!, unit: u! }, ...(signatures ?? []).slice(1)] as unknown as Obj[] })
    if (ops.length) studio.edit('Project settings', ops)
    close()
  }
  return (
    <Dialog name="Project" className="settings" close={close}>
      <form onSubmit={e => { e.preventDefault(); save() }}>
        <h2>Project</h2>
        <label>Name<input className="field" value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Length<span><input className="field" value={length} onChange={e => setLength(e.target.value)} aria-invalid={seconds === undefined} /> <i className="soft">minutes and seconds</i></span></label>
        <label>Frames<span><select className="field" value={fps} onChange={e => setFps(Number(e.target.value))}>{[...new Set([...rates, fps])].map(r => <option key={r}>{r}</option>)}</select> <i className="soft">a second{project.film && ', as in the film'}</i></span></label>
        <label>Tempo<span><input className="field" value={bpm} onChange={e => setBpm(e.target.value)} aria-invalid={!(speed >= 20 && speed <= 400)} /> <i className="soft">bpm. Patterns move with it, sounds stay with the film</i></span></label>
        <label>Bars<span><select className="field" value={beats} onChange={e => setBeats(e.target.value)}>{[...new Set([...meters.map(m => m.join('/')), beats])].map(m => <option key={m}>{m}</option>)}</select></span></label>
        <footer><button type="button" className="button" onClick={close}>Leave as it was</button><button className="button primary" disabled={!ok}>Keep</button></footer>
      </form>
    </Dialog>
  )
}

type Made = { file: string; stems: string[]; measured: Measure; here?: boolean }  // `here` if this page has calculated it
const download = (address: string, name: string) => { const a = Object.assign(document.createElement('a'), { href: address, download: name }); document.body.append(a); a.click(); a.remove() }

// The finished sound and everything else that leaves Offscreen.
export function ExportWindow({ close }: { close: () => void }) {
  const id = useStudio(s => s.id)!, loop = useStudio(s => s.loop), name = useStudio(s => s.project!.name || s.id!), [part, setPart] = useState(false), [stems, setStems] = useState(false), [around, setAround] = useState(() => studio.state.headphones), [busy, setBusy] = useState(false), [made, setMade] = useState<Made>(), [done, setDone] = useState<number>()
  useEffect(() => () => { if (made?.here) URL.revokeObjectURL(made.file) }, [made])
  const render = async () => {
    setBusy(true); setMade(undefined)
    try {
      const range = part ? { from: loop.from, to: loop.to } : {}, write = studio.writer
      try {
        setMade(await get<Made>(`/api/projects/${id}/render`, { method: 'POST', body: JSON.stringify({ ...range, ...(around ? { headphones: true } : stems ? { stems: true } : {}) }) }))
      } catch (e) {
        // A small server has no room for many recorded instruments. This computer has.
        if (!write || (stems && !around)) throw e
        const { file, measured } = await write({ ...range, headphones: around }, setDone)
        setMade({ file: URL.createObjectURL(file), stems: [], measured, here: true })
      }
    } catch (e) { studio.tell((e as Error).message) } finally { setBusy(false); setDone(undefined) }
  }
  return (
    <Dialog name="Export" className="settings" close={close}>
      <h2>Export</h2>
      {loop.to > loop.from && <label className="tick"><input type="checkbox" checked={part} onChange={e => setPart(e.target.checked)} />Only the loop</label>}
      <label className="tick"><input type="checkbox" checked={around} onChange={e => setAround(e.target.checked)} />For headphones, with every track at its place around the head</label>
      <label className="tick"><input type="checkbox" checked={stems && !around} disabled={around} onChange={e => setStems(e.target.checked)} />Also one file for each track</label>
      <button className="button primary" style={{ height: 36 }} disabled={busy} onClick={() => void render()}>{busy ? (done === undefined ? 'Writing the sound…' : `Writing the sound on this computer, ${Math.round(100 * done)} %`) : 'Write the sound as WAV'}</button>
      {made && <Result made={made} name={name} />}
      <h3>Other files</h3>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="button" onClick={() => download(`/api/projects/${id}/midi`, `${name}.mid`)}>The score as MIDI</button>
        <button className="button" onClick={() => { const address = URL.createObjectURL(new Blob([JSON.stringify(studio.state.project, null, 2)], { type: 'application/json' })); download(address, `${name}.offscreen.json`); setTimeout(() => URL.revokeObjectURL(address), 10_000) }}>The project file</button>
      </div>
    </Dialog>
  )
}
const level = (v: number | null, unit: string) => (v === null || !Number.isFinite(v) ? 'silent' : `${v.toFixed(1).replace('-', '−')} ${unit}`)
function Result({ made: { file, stems, measured }, name }: { made: Made; name: string }) {
  return (
    <div className="made" role="status">
      <a className="button primary" href={file} download={`${name}.wav`}>Download {name}.wav</a>
      {stems.map(s => { const track = decodeURIComponent(s.split('/').at(-1)!); return <a key={s} className="button" href={s} download={`${name}, ${track}`}>{track}</a> })}
      <p className="soft">Loudness {level(measured.loudness, 'LUFS')}, highest peak {level(measured.peak, 'dB')}.{measured.peak !== null && measured.peak > -0.1 && ' That is close to clipping. A limiter on the master keeps it below.'}</p>
    </div>
  )
}
