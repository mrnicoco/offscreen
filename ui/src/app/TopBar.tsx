import { useEffect, useRef } from 'react'
import { openMenu } from '../controls/menu.tsx'
import { Icon } from '../controls/Icon.tsx'
import { Meter } from '../controls/Meter.tsx'
import { onFrame } from '../core/frame.ts'
import { written } from '../core/keys.ts'
import { studio } from '../core/studio.ts'
import { choices, look, setTheme } from '../core/theme.ts'
import { useStudio } from '../core/useStudio.ts'
import { useTempo } from '../core/useTempo.ts'
import { openWindow } from '../find/find.ts'
import { Mark, Word } from './Logo.tsx'
import { turnTo } from '../talk/side.ts'
import { StudioPc } from './StudioPc.tsx'

export function TopBar() {
  const screen = useStudio(s => s.screen), headphones = useStudio(s => s.headphones)
  const name = useStudio(s => s.project?.name || s.id), playing = useStudio(s => s.playing), loop = useStudio(s => s.loop.on), lost = useStudio(s => s.connection === 'lost')
  return (
    <header>
      <button className="wordmark" onClick={() => openProject(null)} title="All projects"><Mark size={26} /><Word height={15} /></button>
      <button className="button quiet" style={{ flex: '0 1 auto', fontWeight: 500, minWidth: 60, maxWidth: 200, marginLeft: -10 }} onClick={() => openWindow('project')} title="Name, length and tempo"><span className="cut">{name}</span></button>
      <div className="group" role="group" aria-label="Screen">
        <button className="button" aria-pressed={screen === 'edit'} onClick={() => turnTo('edit')} title="The timeline (X)">Edit</button>
        <button className="button" aria-pressed={screen === 'mix'} onClick={() => turnTo('mix')} title="The places of the sounds (X)">Mix</button>
      </div>
      <div style={{ display: 'flex', gap: 4 }}>
        <button className="button" onClick={() => studio.seek(0)} aria-label="Back to the start" title="Back to the start (Home)"><Icon name="start" /></button>
        <button className="button primary" style={{ width: 46 }} onClick={() => studio.toggle()} aria-label={playing ? 'Pause' : 'Play'} title={`${playing ? 'Pause' : 'Play'} (Space)`}><Icon name={playing ? 'pause' : 'play'} /></button>
        <button className="button" onClick={() => studio.setLoop({ on: !loop })} aria-pressed={loop} title="Loop on or off (L). Drag along the strip above the ruler to choose the part.">Loop</button>
      </div>
      <Clock />
      <button className="search" onClick={() => openWindow('find')} title="Find, set or do anything by name"><Icon name="search" /><span className="cut grow" style={{ textAlign: 'left' }}>Find or do anything</span><kbd>{written('mod+k')}</kbd></button>
      <div className="grow" />
      {lost && <span className="lost" role="status">No connection. Trying again…</span>}
      <button className="button" aria-pressed={headphones} aria-label="Headphones" onClick={() => studio.wear(!headphones)} title={headphones ? 'You hear every sound from its place around your head. Click for the stereo mix (H)' : 'You hear the stereo mix. Click to hear the places on headphones (H)'}><Icon name="headphones" /><span className="roomy">Headphones</span></button>
      <StudioPc />
      <div style={{ display: 'flex', gap: 4 }}>
        <button className="button" onClick={() => studio.undo()} aria-label="Undo" title={`Undo your last change (${written('mod+z')})`}><Icon name="undo" /></button>
        <button className="button" onClick={() => studio.redo()} aria-label="Redo" title={`Redo (${written('mod+shift+z')})`}><Icon name="redo" /></button>
      </div>
      <button className="button" onClick={() => openWindow('export')} title="The finished sound, the score and the project as files">Export</button>
      <button className="button quiet" onClick={e => openMenu(e.currentTarget, choices.map(c => ({ label: c.name, checked: look.state.choice === c.choice, run: () => setTheme(c.choice) })), 'Light or dark')} title="Light or dark" aria-label="Light or dark" aria-haspopup="menu"><Icon name="theme" /></button>
      <button className="button quiet" onClick={() => openWindow('keys')} title="Keys and gestures (?)" aria-label="Keys and gestures" style={{ fontWeight: 600, marginInline: -8 }}>?</button>
      <button className="button quiet" onClick={() => { studio.select({ layer: 'master', setting: null, items: [] }); studio.show('sound') }} title="Open the master" aria-label="Open the master">
        <Meter at="master" flat style={{ width: 96, height: 8 }} />
      </button>
    </header>
  )
}

function Clock() {
  const code = useRef<HTMLSpanElement>(null), bar = useRef<HTMLSpanElement>(null), tempo = useTempo()
  useEffect(() => {
    let shown = -1
    return onFrame(() => {
      const now = studio.now(), frame = tempo.frame(now)
      if (frame === shown || !code.current) return
      shown = frame
      code.current.textContent = tempo.code(now)
      bar.current!.textContent = `Bar ${tempo.position(tempo.beats(now))}`
    })
  }, [tempo])
  return <div className="clock"><span ref={code} /><span ref={bar} className="soft" /></div>
}

// The address of the page names the project, so it can be kept as a bookmark.
export function openProject(id: string | null) {
  history.pushState(null, '', id ? `?project=${encodeURIComponent(id)}` : location.pathname)
  studio.open(id)
}
