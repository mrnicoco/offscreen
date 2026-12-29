// The MIDI keyboards of this computer. Whoever listened last hears the keys, such as the note editor.
import { keep, kept } from '../core/keep.ts'
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { playLive } from './live.ts'

export const keyboard = new Store<{ is: 'off' | 'asking' | 'on'; names: string[] }>({ is: 'off', names: [] })

/** What a MIDI keyboard does: the three bytes of a message, and how many milliseconds ago. */
export type Hears = (status: number, a: number, b: number, ago: number) => void
const ears: Hears[] = [(status, a, b) => playLive(status, a, b)]
export function hearKeys(hears: Hears): () => void { ears.push(hears); return () => { ears.splice(ears.indexOf(hears), 1) } }

let access: MIDIAccess | undefined
function look() {
  if (!access || keyboard.state.is !== 'on') return
  const inputs = [...access.inputs.values()].filter(i => i.state === 'connected')
  for (const i of inputs) i.onmidimessage = ({ data, timeStamp }) => {
    if (data && data.length > 1 && data[0]! >= 0x80 && data[0]! < 0xf0) ears.at(-1)!(data[0]!, data[1]!, data[2] ?? 0, Math.max(0, performance.now() - timeStamp))
  }
  keyboard.set({ names: inputs.map(i => i.name ?? 'MIDI keyboard') })
}

export const hasMidi = () => typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator

export async function connectKeyboard(): Promise<void> {
  if (!hasMidi()) return studio.tell('This browser can\'t read MIDI keyboards. Chrome, Edge and Firefox can.')
  keyboard.set({ is: 'asking' })
  try {
    access = await navigator.requestMIDIAccess()
    keyboard.set({ is: 'on' }); keep('keyboard', true)
    access.onstatechange = look
    look()
    if (!keyboard.state.names.length) studio.tell('No MIDI keyboard found yet. It appears here as soon as you plug it in.')
  } catch { keyboard.set({ is: 'off' }); studio.tell('The browser did not allow MIDI. You can allow it in the settings of this site.') }
}
export function forgetKeyboard() {
  for (const i of access?.inputs.values() ?? []) i.onmidimessage = null
  keep('keyboard', false); keyboard.set({ is: 'off', names: [] })
}

// Comes back by itself where the person allowed it before.
if (hasMidi() && kept('keyboard', false)) void navigator.permissions?.query({ name: 'midi' as PermissionName }).then(p => { if (p.state === 'granted') return connectKeyboard() }, () => {})
