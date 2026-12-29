// Brings recordings into the project: any file that the browser can read, kept as WAV.
import { studio } from '../core/studio.ts'
import type { Obj } from '../core/types.ts'
import { slug } from '../sound/edits.ts'
import { addTrack, placeFor } from './newTracks.ts'

export function wav(sound: AudioBuffer): ArrayBuffer {
  const sides = Math.min(2, sound.numberOfChannels), frames = sound.length, size = frames * sides * 3, view = new DataView(new ArrayBuffer(44 + size))
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; ++i) view.setUint8(at + i, s.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, sides, true)
  view.setUint32(24, sound.sampleRate, true); view.setUint32(28, sound.sampleRate * sides * 3, true); view.setUint16(32, sides * 3, true); view.setUint16(34, 24, true); text(36, 'data'); view.setUint32(40, size, true)
  const data = Array.from({ length: sides }, (_, i) => sound.getChannelData(i))
  let at = 44
  for (let i = 0; i < frames; ++i) for (const d of data) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(d[i]! * 8388607)))
    view.setUint8(at, v & 255); view.setInt16(at + 1, v >> 8, true); at += 3
  }
  return view.buffer
}

const mark = async (bytes: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join('')

// Keeps a sound in the open project, and says where.
export async function keepSound(file: File): Promise<{ name: string; file: string; seconds: number }> {
  try {
    const bytes = await file.arrayBuffer(), sound = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice(0)), name = file.name.replace(/\.[^.]+$/, '')
    const known = /\.wav$/i.test(file.name), called = `${slug(name) || 'recording'}-${await mark(bytes)}`
    const r = await fetch(`/api/projects/${studio.state.id!}/recordings/${called}.wav`, { method: 'PUT', body: known ? bytes : wav(sound) })
    const answer = await r.json().catch(() => ({})) as { file?: string; error?: string }
    // The name holds a mark of the content, so a file of that name is this one, brought in before.
    if (!r.ok && !answer.error?.includes('already')) throw new Error(answer.error ?? `the server answered ${r.status}`)
    return { name, file: answer.file ?? `recordings/${called}.wav`, seconds: sound.duration }
  } catch (e) { throw new Error(e instanceof DOMException ? `${file.name} is not a sound that this browser can read` : `${file.name}: ${(e as Error).message}`) }
}

export async function bring(files: Iterable<File>, start: number, into?: string) {
  for (const file of files) try {
    studio.tell(`Reading ${file.name}…`)
    const { name, file: kept, seconds } = await keepSound(file), { project, selection } = studio.state
    const { ops, at } = addTrack(project!, { name, kind: 'track', clips: [{ id: 'first', start: Number(start.toFixed(5)), length: Number(seconds.toFixed(5)) }], source: { type: 'file', file: kept } as Obj } as never, into ?? placeFor(project!, selection.layer))
    studio.edit(`Brought in ${name}`, ops)
    studio.select({ layer: at, setting: null, items: [`${at}/clips/first`] })
    studio.tell(null)
  } catch (e) { studio.tell((e as Error).message) }
}
