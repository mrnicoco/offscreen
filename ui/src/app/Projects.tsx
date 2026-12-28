import { useEffect, useRef, useState } from 'react'
import { createProject, type Listed, listProjects } from '../core/server.ts'
import { studio } from '../core/studio.ts'
import type { Project } from '../core/types.ts'
import { families } from '../core/colour.ts'
import { fresh } from '../sound/edits.ts'
import { Mark, Word } from './Logo.tsx'
import { openProject } from './TopBar.tsx'

const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`

// What most films need. Anything can be moved, renamed or removed later.
const groups = [{ id: 'sfx', name: 'SFX', kind: 'group', colour: families.sound, children: [] }, { id: 'score', name: 'Score', kind: 'group', colour: families.score, children: [] }, { id: 'dialogue', name: 'Dialogue', kind: 'group', colour: families.dialogue, children: [] }]

export function Projects() {
  const [list, setList] = useState<Listed[]>(), [name, setName] = useState(''), file = useRef<HTMLInputElement>(null)
  useEffect(() => { listProjects().then(setList, e => studio.tell(e.message)) }, [])

  const create = async (project: Project) => {
    try {
      const id = fresh((list ?? []).map(p => p.id), project.name || 'film')
      await createProject(id, project)
      openProject(id)
    } catch (e) { studio.tell((e as Error).message) }
  }
  const read = async (chosen?: File) => {
    if (!chosen) return
    try { await create(JSON.parse(await chosen.text())) } catch { studio.tell(`${chosen.name} is not an Offscreen project`) }
  }
  return (
    <div className="projects">
      <h1 aria-label="Offscreen"><Mark size={176} /><Word height={52} /></h1>
      {list && list.length > 0 && <ul>{list.map(p => (
        <li key={p.id}><button onClick={() => openProject(p.id)}><b className="cut grow" style={{ fontWeight: 500 }}>{p.name || p.id}</b><span className="soft">{length(p.seconds)}</span></button></li>
      ))}</ul>}
      <form style={{ display: 'flex', gap: 6 }} onSubmit={e => { e.preventDefault(); void create({ offscreen: 1, name: name.trim(), fps: 25, length_seconds: 60, tempo: [{ beat: 0, bpm: 120 }], tracks: groups } as unknown as Project) }}>
        <input className="field" style={{ width: 260, height: 32 }} placeholder="Name of a new film" aria-label="Name of a new film" value={name} onChange={e => setName(e.target.value)} />
        <button className="button primary" style={{ height: 32 }} disabled={!name.trim()}>New project</button>
        <button type="button" className="button" style={{ height: 32 }} onClick={() => file.current?.click()}>Open a project file</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => { void read(e.target.files?.[0]); e.target.value = '' }} />
      </form>
    </div>
  )
}
