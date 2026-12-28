import { useState } from 'react'
import { type Shortcuts, shortcutsHere, written } from '../core/keys.ts'
import { openWindow } from '../find/find.ts'
import { Icon } from '../controls/Icon.tsx'
import { Dialog } from './Dialog.tsx'

const mouse: [string, [string, string][]][] = [
  ['The loop, above the ruler', [['Drag', 'Loop a part'], ['Its ends', 'Make it longer or shorter'], ['Its middle', 'Move it. Click for on or off'], ['Double-click', 'Loop the scene']]],
  ['A clip', [['Drag', 'Move it, also to another track'], ['Its ends', 'Trim it. A pattern repeats'], ['Top corners', 'Fade in or out'], ['Line across', 'Its volume'], [`${written('alt+x').replace(/ ?X$/, '')} drag`, 'Copy it'], ['⇧ click', 'Choose several'], ['Double-click', 'Open its notes or its sound'], ['Right-click', 'Everything else']]],
  ['The timeline', [['Pinch', 'Zoom where the mouse is'], [`${written('mod+x').replace(/ ?X$/, '')} wheel`, 'Zoom too'], ['Middle button', 'Drag it around'], ['Drag on empty', 'Choose several clips'], ['Drop a file', 'Bring in a recording']]],
  ['A knob', [['Drag', 'Up or down, ⇧ for small steps'], ['Wheel', 'Turns it'], ['Its number', 'Type a value'], ['Double-click', 'Back to the start value'], ['A, beside it', 'Automate it on the timeline'], ['Drop on it', 'An LFO, an envelope, or something in the film']]],
]
const twins = new Set(['='])  // the same key without Shift

export function Keys({ close }: { close: () => void }) {
  // What was under the mouse when this opened.
  const [groups] = useState(() => { const all = shortcutsHere(), here = all.slice(0, -1), everywhere = all.slice(-1); return [...(here.length ? [['Where the mouse is', here] as const] : []), ['Everywhere', everywhere] as const] })
  const rows = (list: readonly Shortcuts[]) => { const seen = new Set<string>(); return list.flatMap(s => Object.entries(s)).filter(([k]) => !twins.has(k) && !seen.has(k) && seen.add(k)) }
  return (
    <Dialog name="Keys and gestures" className="sheet" close={close}>
      <div className="learn"><button className="button primary" onClick={() => openWindow('tutorial')}><Icon name="play" />Watch the tutorial</button><span className="soft">4 minutes, in French</span></div>
      {groups.map(([name, list]) => <section key={name}><h3>{name}</h3>{rows(list).map(([k, s]) => <p key={k}><kbd>{written(k)}</kbd><span>{s.does}</span></p>)}</section>)}
      {mouse.map(([name, list]) => <section key={name}><h3>{name}</h3>{list.map(([k, does]) => <p key={k}><kbd>{k}</kbd><span>{does}</span></p>)}</section>)}
    </Dialog>
  )
}
