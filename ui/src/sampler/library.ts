// The instruments that all projects share: what the library has, and how new ones come in from files or from the web.
import type { Pack } from '../../../server/src/library.ts'
import { type Folder, type Found, type Made, each, facts, slug } from '../../../server/src/instruments/groups.ts'
import { sf2 } from '../../../server/src/instruments/sf2.ts'
import { sfz, sfzNames } from '../../../server/src/instruments/sfz.ts'
import { wavs } from '../../../server/src/instruments/wavs.ts'
import { get } from '../core/server.ts'
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import type { Layer, Obj } from '../core/types.ts'
import { openWindow } from '../find/find.ts'
import { nameAt, project } from '../sound/Choices.tsx'
import { notesOf } from '../sound/edits.ts'
import { resolve } from '../sound/address.ts'
import type { free } from './free.ts'
import { addTrack, homeOf } from '../timeline/newTracks.ts'
import { wav } from '../timeline/recordings.ts'
export type { Pack }

export type Collection = { name: string; licence?: string; url?: string; bytes?: number; found: Found[] }  // instruments that are not in the library yet
type Busy = { name: string; says: string }
export const library = new Store<{ packs: Pack[] | null; track: string | null; offered: Collection | null; busy: Busy | null }>({ packs: null, track: null, offered: null, busy: null })

// Opens the library for a track that exists, or to make a new one.
export function chooseInstrument(track: string | null = null) { library.set({ track, offered: null }); openWindow('instruments'); void refresh() }
export const refresh = () => get<Pack[]>('/api/library').then(packs => library.set({ packs }), e => studio.tell((e as Error).message))

// ---- Into the project

export async function play(pack: string, id: string, name: string) {
  const { track } = library.state
  try {
    const { source } = await get<{ source: Obj }>(`/api/library/${pack}/${id}`), { project: root, selection } = studio.state
    if (!root) return
    if (track) {
      const old = resolve(project(), studio.state.catalogue!, `${track}/source`)?.value as Obj | undefined
      studio.edit(`Made ${nameAt(track)} with ${name}`, [{ op: 'set', at: `${track}/source`, value: { ...source, ...(old ? notesOf(old) : {}) } }])
      studio.select({ setting: null })
    } else {
      const { ops, at } = addTrack(root, { name, kind: 'track', level_db: -6, source: { ...source, placements: [] } } as unknown as Omit<Layer, 'id'>, homeOf(root, selection.layer, 'Synth'))
      studio.edit(`New track: ${name}`, ops)
      studio.select({ layer: at, setting: null, items: [] })
    }
    studio.show('sound')
    openWindow(null)
  } catch (e) { studio.tell((e as Error).message) }
}

// Lets one note of an instrument be heard, without a track.
let sounding: AudioContext | undefined
export async function hear(pack: string, id: string) {
  const audio = sounding ??= new AudioContext()
  void audio.resume()
  try {
    const { source } = await get<{ source: Obj }>(`/api/library/${pack}/${id}`)
    const groups = (source.groups as Obj[]).filter(g => !g.mute && (g.play_on ?? 'press') === 'press'), zones = (groups[0] ?? (source.groups as Obj[])[0]).zones as Obj[]
    const far = (z: Obj) => Math.abs(Number(z.root ?? 60) - 60) + (Array.isArray(z.velocities) && !(Number(z.velocities[0]) <= 0.7 && Number(z.velocities[1]) > 0.7) ? 6 : 0)
    const zone = zones.reduce((a, b) => (far(b) < far(a) ? b : a))
    const file = await (await fetch(`/files/${zone.file}`, { cache: 'force-cache' })).blob(), sound = await audio.decodeAudioData(await file.arrayBuffer())
    const from = new AudioBufferSourceNode(audio, { buffer: sound }), level = new GainNode(audio, { gain: Math.min(4, 10 ** (Number(zone.level_db ?? 0) / 20)) })
    from.connect(level).connect(audio.destination)
    from.start(0, Number(zone.start ?? 0) / (await facts(file, id)).rate)
    level.gain.setTargetAtTime(0, audio.currentTime + 2.5, 0.2)
    from.stop(audio.currentTime + 4)
  } catch (e) { studio.tell((e as Error).message) }
}

// ---- Into the library

// A browser reads nearly every kind of sound. It must not change the rate, because loops count the samples.
async function decode(sound: Blob): Promise<Blob> {
  const bytes = await sound.arrayBuffer(), d = new DataView(bytes), word = (at: number) => (at + 4 <= d.byteLength ? String.fromCharCode(d.getUint8(at), d.getUint8(at + 1), d.getUint8(at + 2), d.getUint8(at + 3)) : '')
  const rate = word(0) === 'fLaC' ? d.getUint32(18) >>> 12 : word(0) === 'OggS' && word(29) === 'vorb' ? d.getUint32(40, true) : 44100
  return new Blob([wav(await new OfflineAudioContext(2, 1, rate >= 8000 && rate <= 96000 ? rate : 48000).decodeAudioData(bytes))])
}

type Picked = { path: string; file: File }
export const picked = (files: Iterable<File>): Picked[] => [...files].map(file => ({ path: file.webkitRelativePath || file.name, file })).filter(p => !p.path.split('/').some(part => part.startsWith('.')))
const folderOf = (files: Picked[]): Folder => {
  const byName = new Map(files.map(f => [f.path, f.file]))
  return { names: [...byName.keys()], read: async name => byName.get(name)! }
}
const sounds = /\.(wav|flac|ogg|mp3|m4a|aac|opus|aif|aiff)$/i

// Finds the instruments in some files: each SFZ file, each preset of a SoundFont, or the recordings themselves as one.
export async function look(files: Picked[]): Promise<Collection> {
  const top = files[0]?.path.includes('/') ? files[0].path.split('/')[0] : undefined, plain = (f: Picked) => f.file.name.replace(/\.[^.]+$/, '')
  const fonts = files.filter(f => /\.sf[23]$/i.test(f.path)), texts = files.filter(f => /\.sfz$/i.test(f.path)), recordings = files.filter(f => sounds.test(f.path))
  if (fonts.length) return { name: fonts.length === 1 ? plain(fonts[0]!) : top ?? 'SoundFonts', found: (await Promise.all(fonts.map(f => sf2(f.file, decode)))).flat() }
  if (texts.length) {
    if (texts.length === files.length) throw new Error('An SFZ file only names its recordings. Choose the folder that holds both')
    return { name: top ?? plain(texts[0]!), found: sfz(folderOf(files), decode) }
  }
  if (!recordings.length) throw new Error('There is no SFZ file, SoundFont or recording in there')
  const name = top ?? (recordings.length === 1 ? plain(recordings[0]!) : plain(recordings[0]!).replace(/[\s_-]*[a-g][#b]?-?\d.*$/i, '') || 'Sounds')
  return { name: 'My sounds', found: [{ name, make: () => wavs(folderOf(recordings), name, decode) }] }
}

export async function lookAt({ name, licence, url, repository, version, read: named }: (typeof free)[number]): Promise<Collection> {
  const r = await fetch(`https://api.github.com/repos/${repository}/git/trees/${version}?recursive=1`)
  if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub allows no more requests for now. Try again in an hour' : `GitHub answered ${r.status}`)
  const files = ((await r.json()) as { tree: { path: string; type: string; size?: number }[] }).tree.filter(t => t.type === 'blob'), names = files.map(t => t.path), bytes = files.reduce((sum, f) => sum + (sounds.test(f.path) ? f.size ?? 0 : 0), 0)
  const read = async (path: string) => {
    for (let tries = 0; ; ++tries) try {
      const r = await fetch(`https://raw.githubusercontent.com/${repository}/${version}/${path.split('/').map(encodeURIComponent).join('/')}`)
      if (r.ok) return await r.blob()
      throw new Error(`${path} can't be fetched, GitHub answered ${r.status}`)
    } catch (e) { if (tries === 3) throw e; await new Promise(done => setTimeout(done, 1000 * 2 ** tries)) }
  }
  const folder = { names, read: async (path: string) => { const b = await read(path); if (!/\.sfz$/i.test(path)) count(); return b } }
  return { name, licence, url, bytes, found: (sfzNames(folder).length ? sfz(folder, decode) : []).map(f => ({ ...f, name: named(f.name) })).sort((a, b) => a.name.localeCompare(b.name)) }
}
let read = 0
function count() { ++read; const { busy } = library.state; if (busy) library.set({ busy: { ...busy, says: `${read} recordings fetched` } }) }

const partSize = 50e6
async function send(path: string, sound: Blob) {
  const put = async (query: string, body: Blob) => { await get(`${path}${query}`, { method: 'PUT', body }) }
  if (sound.size <= 90e6) return put('', sound)
  for (let from = 0; from < sound.size; from += partSize) await put(`?from=${from}&size=${sound.size}`, sound.slice(from, from + partSize))
}

// Brings one instrument in: first its recordings, and then the sampler that plays them.
export async function keep(from: Collection, found: Found): Promise<{ pack: string; id: string } | undefined> {
  if (library.state.busy) return
  const pack = slug(from.name).slice(0, 64) || 'instruments', id = slug(found.name).slice(0, 64) || 'instrument'
  read = 0
  library.set({ busy: { name: found.name, says: 'Reading…' } })
  try {
    const { source, sounds, remarks }: Made = await found.make(), named = structuredClone(source), prefix = from.name === 'My sounds' ? `${id}-` : ''
    for (const g of named.groups as Obj[]) for (const z of g.zones as Obj[]) z.file = `library/${pack}/${prefix}${z.file}`
    let sent = 0
    await each(sounds, async ([name, sound]) => {
      await send(`/api/library/${pack}/${prefix}${name}`, await sound())
      library.set({ busy: { name: found.name, says: `${++sent} of ${sounds.size} recordings kept` } })
    }, 4)
    await get(`/api/library/${pack}`, { method: 'POST', body: JSON.stringify({ name: from.name, licence: from.licence, url: from.url, instrument: { id, name: found.name, source: named } }) })
    await refresh()
    if (remarks.length) studio.tell(`${found.name} is there. ${remarks.join('. ')}`)
    return { pack, id }
  } catch (e) { studio.tell(`${found.name}: ${(e as Error).message}`) } finally { library.set({ busy: null }) }
}
export async function forget(pack: string, id: string) {
  try { await get(`/api/library/${pack}/${id}`, { method: 'DELETE' }); await refresh() } catch (e) { const m = (e as Error).message; studio.tell(m.charAt(0).toUpperCase() + m.slice(1)) }
}
