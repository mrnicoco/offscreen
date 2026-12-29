import { useEffect, useState } from 'react'
import { MenuHost } from '../controls/menu.tsx'
import { pull } from '../core/drag.ts'
import { keep, kept } from '../core/keep.ts'
import { startKeys } from '../core/keys.ts'
import { studio } from '../core/studio.ts'
import { useKeys } from '../core/useKeys.ts'
import { useStore } from '../core/store.ts'
import { look } from '../core/theme.ts'
import { useStudio } from '../core/useStudio.ts'
import { openWindow, windows } from '../find/find.ts'
import { Find } from '../find/Find.tsx'
import { addMarker } from '../picture/Picture.tsx'
import { layers, resolve } from '../sound/address.ts'
import { flip } from '../sound/edits.ts'
import type { Obj } from '../sound/types.ts'
import { MixScreen } from '../mix/MixScreen.tsx'
import { turnTo, writeComment } from '../talk/side.ts'
import { SidePanel } from '../talk/SidePanel.tsx'
import { PluginWindow } from '../window/PluginWindow.tsx'
import { Timeline } from '../timeline/Timeline.tsx'
import { lower } from './panels.tsx'
import { calls } from './calls.ts'
import { Keys } from './Keys.tsx'
import { ExportWindow, ProjectWindow } from './ProjectWindow.tsx'
import { InstrumentsWindow } from '../sampler/InstrumentsWindow.tsx'
import { Projects } from './Projects.tsx'
import { openProject, TopBar } from './TopBar.tsx'
import { Tutorial } from './Tutorial.tsx'

const fromAddress = () => studio.open(new URLSearchParams(location.search).get('project'))

export function App() {
  const id = useStudio(s => s.id), ready = useStudio(s => !!s.project && !!s.catalogue), theme = useStore(look, s => s.theme)
  useEffect(() => {
    fromAddress()
    addEventListener('popstate', fromAddress)
    const stop = startKeys()
    return () => { removeEventListener('popstate', fromAddress); stop(); studio.open(null) }
  }, [])
  // Another theme makes the studio anew, so that everything drawn on a canvas takes its colours again.
  return <>{!id ? <Projects /> : ready ? <Studio key={theme} /> : <Opening />}<Toast /><MenuHost /></>
}

function Opening() {
  const lost = useStudio(s => s.connection === 'lost')
  return <div className="projects"><p className="soft" role="status">{lost ? 'This project can\'t be opened. It may have another name now, or the server is not there. Trying again…' : 'Opening…'}</p>{lost && <button className="button primary" onClick={() => openProject(null)}>All projects</button>}</div>
}

function Studio() {
  const [height, setHeight] = useState(() => kept('lower', Math.min(340, Math.round(innerHeight * 0.42)))), tab = useStudio(s => s.tab), screen = useStudio(s => s.screen)
  const limit = (h: number) => Math.min(Math.max(h, 120), innerHeight - 52 - 180)
  const { Panel } = lower.find(p => p.id === tab)!
  const toggleLayer = (what: 'mute' | 'solo') => {
    const { project, catalogue, selection: { layer } } = studio.state, found = resolve(project!, catalogue!, layer)
    if (layer === 'master' || !found) return
    const on = !(found.value as Obj)[what]
    studio.edit(`${on ? '' : 'End '}${what === 'mute' ? 'Mute' : 'Solo'} ${found.name}`, [flip(layer, what, on)])
  }
  useKeys(null, {
    Space: { does: 'Play or pause', run: () => studio.toggle() },
    Home: { does: 'Back to the start', run: () => studio.seek(0) },
    ArrowLeft: { does: 'One frame back', run: () => studio.seek(studio.now() - 1 / (studio.state.project!.fps ?? 25)) },
    ArrowRight: { does: 'One frame on', run: () => studio.seek(studio.now() + 1 / (studio.state.project!.fps ?? 25)) },
    'shift+ArrowLeft': { does: 'One second back', run: () => studio.seek(studio.now() - 1) },
    'shift+ArrowRight': { does: 'One second on', run: () => studio.seek(studio.now() + 1) },
    ArrowUp: { does: 'Previous layer', run: () => step(-1) },
    ArrowDown: { does: 'Next layer', run: () => step(1) },
    l: { does: 'Loop on or off', run: () => studio.setLoop({ on: !studio.state.loop.on }) },
    m: { does: 'Mute the layer', run: () => toggleLayer('mute') },
    s: { does: 'Hear only the layer', run: () => toggleLayer('solo') },
    1: { does: 'Sound', run: () => studio.show('sound') },
    2: { does: 'Notes', run: () => studio.show('notes') },
    3: { does: 'Mixer', run: () => studio.show('mixer') },
    4: { does: 'Movement', run: () => studio.show('movement') },
    x: { does: 'Edit or mix', run: () => turnTo(studio.state.screen === 'mix' ? 'edit' : 'mix') },
    h: { does: 'Headphones or stereo', run: () => studio.wear(!studio.state.headphones) },
    'mod+z': { does: 'Undo your last change', run: () => studio.undo() },
    'mod+shift+z': { does: 'Redo', run: () => studio.redo() },
    'mod+k': { does: 'Find, set or do anything', run: () => openWindow('find') },
    'shift+c': { does: 'Comment on what is chosen', run: writeComment },
    'shift+m': { does: 'New cue in the film', run: () => addMarker('cue') },
    '?': { does: 'This list', run: () => openWindow('keys') },
  })
  return (
    <div className="studio">
      <TopBar />
      <main>
        {screen === 'mix' ? <MixScreen /> : <section className="upper" aria-label="Timeline"><Timeline /></section>}
        <div className="divider" role="separator" aria-label="Drag to resize the lower panel" title="Drag to resize. Double-click for the first size."
          onDoubleClick={() => { setHeight(340); keep('lower', 340) }}
          onPointerDown={e => {
            let now = height
            pull(e, { move: (_dx, dy) => setHeight(now = limit(height - dy)), end: () => keep('lower', now), cancel: () => setHeight(height) })
          }} />
        <section className="lower" aria-label="Editor" style={{ height: limit(height) }}>
          <div className="tabs" role="tablist" aria-label="Editor">
            {lower.map(p => <button key={p.id} role="tab" aria-selected={p.id === tab} onClick={() => studio.show(p.id)}>{p.name}</button>)}
          </div>
          <div role="tabpanel" aria-label={lower.find(p => p.id === tab)!.name}><Panel /></div>
        </section>
      </main>
      <SidePanel />
      <PluginWindow />
      <Windows />
    </div>
  )
}

function Windows() {
  const open = useStore(windows, s => s.open), close = () => openWindow(null)
  useEffect(() => close, [])
  return open === 'find' ? <Find calls={calls} close={close} /> : open === 'keys' ? <Keys close={close} /> : open === 'tutorial' ? <Tutorial close={close} /> : open === 'project' ? <ProjectWindow close={close} /> : open === 'export' ? <ExportWindow close={close} /> : open === 'instruments' && <InstrumentsWindow close={close} />
}

function step(by: number) {
  const { project, selection } = studio.state, all = [...layers(project as unknown as Obj).map(r => r.at), 'master']
  const next = all[Math.min(all.length - 1, Math.max(0, all.indexOf(selection.layer) + by))]
  if (next) studio.select({ layer: next, setting: null, items: [] })
}

function Toast() {
  const message = useStudio(s => s.message)
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => studio.tell(null), Math.max(3500, message.length * 70))
    return () => clearTimeout(timer)
  }, [message])
  return message && <div className="toast" role="status">{message}</div>
}
