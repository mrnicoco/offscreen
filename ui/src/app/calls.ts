// What the studio can do, for the find box.
import { studio } from '../core/studio.ts'
import { choices, setTheme } from '../core/theme.ts'
import type { Call } from '../find/things.ts'
import { openWindow } from '../find/find.ts'
import { addMarker } from '../picture/Picture.tsx'
import { side, turnTo, writeComment } from '../talk/side.ts'
import { addMenu } from '../timeline/actions.ts'
import { getProgram } from './program.ts'
import { showTime } from '../timeline/view.ts'

// A new window can only open after the find box has closed.
const next = (run: () => void) => () => { setTimeout(run) }
export const calls: (Call & { run: () => void })[] = [
  ...addMenu(() => document.querySelector<HTMLInputElement>('[data-recordings]')?.click()).flatMap(i => (typeof i === 'object' && 'run' in i ? [{ name: `New track: ${i.label.replace('…', '')}`, hint: i.hint, words: 'add create make', run: i.run }] : [])),
  { name: 'Export the sound', words: 'render wav stems download bounce mix', run: next(() => openWindow('export')) },
  { name: 'Project settings', hint: 'name, length, frames, tempo, bars', words: 'fps bpm signature film duration', run: next(() => openWindow('project')) },
  ...choices.map(c => ({ name: `Colours: ${c.name.toLowerCase()}`, words: 'theme light dark night day appearance', run: () => setTheme(c.choice) })),
  { name: 'Watch the tutorial', hint: 'a film of 4 minutes, in French', words: 'help video learn start tutoriel aide', run: next(() => openWindow('tutorial')) },
  { name: 'Keys and gestures', words: 'shortcuts help keyboard mouse', run: next(() => openWindow('keys')) },
  { name: 'Write a comment', hint: 'about what is chosen', words: 'note claude', run: next(writeComment) },
  { name: 'New cue at the playhead', words: 'add marker', run: () => addMarker('cue') },
  { name: 'New scene at the playhead', words: 'add marker cut', run: () => addMarker('scene') },
  { name: 'Show the whole film', words: 'zoom fit all', run: () => showTime(0, studio.state.project!.length_seconds) },
  { name: 'Loop on or off', words: 'repeat', run: () => studio.setLoop({ on: !studio.state.loop.on }) },
  { name: 'Play or pause', words: 'start stop', run: () => studio.toggle() },
  { name: 'Undo', hint: 'your last change', words: 'back', run: () => studio.undo() },
  { name: 'Redo', words: 'again', run: () => studio.redo() },
  { name: 'Show the history', words: 'changes versions restore', run: () => side.set({ tab: 'history' }) },
  { name: 'Search for new plugins', hint: 'on the studio PC', words: 'vst scan instruments effects windows computer', run: () => studio.searchPlugins() },
  { name: 'Download the plugin program', hint: 'for the studio PC, Windows', words: 'install update vst exe computer get', run: getProgram },
  { name: 'Open the mixer', words: 'faders levels', run: () => studio.show('mixer') },
  { name: 'Mix around you', hint: 'the places of the sounds', words: 'spatial surround position 3d binaural screen', run: () => turnTo('mix') },
  { name: 'Edit on the timeline', words: 'screen clips', run: () => turnTo('edit') },
  { name: 'Headphones or stereo', words: 'binaural listen spatial', run: () => studio.wear(!studio.state.headphones) },
]
