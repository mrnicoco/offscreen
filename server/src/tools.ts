// What Claude can ask for, through MCP.
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { idOf, isObj, type Json, Mistake, type Obj, read } from './address.ts'
import { operation } from './messages.ts'
import { barOf, readNotes, writeNotes } from './notation.ts'
import { type Bringer, offers } from './instruments/bring.ts'
import { about, type Library } from './library.ts'
import type { Plugins } from './plugins.ts'
import type { Projects } from './projects.ts'
import type { Edit } from './store.ts'
import { step } from './window.ts'

const instructions = `Offscreen is an audio studio for the soundtracks and sound effects of films.
A project is a JSON document. Every part has an address made of ids from the outside in, such as "boom/body/compressor/threshold_db".
Read the format with read_format before the first edit, and the project with read_project. Change anything with edit_project, and write notes with write_pattern.
Every edit is checked by the engine, kept in a history and heard at once by the person who has the project open.
You cannot hear the result, but render measures it, for the whole mix or for one "track". Its "analysis" gives the pitch, harmonics, brightness and attack of a note, and its "spectrogram" is a picture of the sound over time. Use them to check a timbre or a part, measure_tracks to balance a mix, and ask the person to listen for the rest. Before a large change, make a copy with copy_project.
The library has instruments made of recordings, for the sampler: list_instruments shows them, and add_instrument puts one on a track. If one is missing, list_instruments with "free" shows a free orchestra, and bring_instrument puts what you need from it into the library. They play without any other computer.
Plugins run on the studio PC of the person. When it is connected, list_plugins and read_plugin_parameters tell what they can do, see_plugin_window shows the window of one, and use_plugin_window clicks and types in it, for example to choose a preset.`

const short = (e: Edit) => `${e.n}. ${e.label} (${e.by}, ${e.at.slice(0, 16).replace('T', ' ')} UTC)${e.undoes ? `, undoes ${e.undoes.join(', ')}` : ''}`

export function outline(project: Obj): string {
  const n = (x: Json | undefined) => (isObj(x) ? `${x.value ?? 'default'}${x.curve ? ' + curve' : ''}${x.modulators ? ` + ${(x.modulators as Json[]).map(m => `${idOf(m)}`).join(', ')}` : ''}` : String(x))
  const lines = [`${project.name ?? 'Untitled'}: ${project.length_seconds} s, tempo ${JSON.stringify(project.tempo ?? [{ beat: 0, bpm: 120 }])}`]
  for (const p of (project.patterns ?? []) as Obj[]) lines.push(`pattern patterns/${p.id}: ${p.beats} beats, ${((p.notes ?? []) as Json[]).length} notes`)
  const walk = (o: Obj, address: string, depth: number) => {
    const facts: string[] = []
    if (isObj(o.source)) {
      const s = o.source, count = (k: string, what: string) => (Array.isArray(s[k]) ? `, ${(s[k] as Json[]).length} ${what}` : '')
      facts.push(`${s.type}${s.type === 'file' ? ` ${s.file}` : ''}${count('notes', 'notes')}${count('placements', 'placements')}`)
      if (s.type === 'sampler') for (const g of (s.groups ?? []) as Obj[]) facts.push(`group ${g.id}: ${((g.zones ?? []) as Json[]).length} zones${g.switch !== undefined ? `, switched on by ${g.switch}` : ''}${g.mute ? ', mute' : ''}`)
    }
    for (const k of ['start', 'level_db', 'pan', 'azimuth_deg', 'elevation_deg', 'distance_m', 'width_deg', 'key']) if (o[k] !== undefined) facts.push(`${k} ${n(o[k])}`)
    for (const k of ['clips', 'inserts', 'sends']) if (Array.isArray(o[k]) && o[k].length) facts.push(`${k}: ${o[k].map(idOf).join(', ')}`)
    for (const k of ['mute', 'solo']) if (o[k]) facts.push(k)
    lines.push(`${'  '.repeat(depth)}${address}: ${facts.join('; ') || 'empty'}`)
    for (const c of (o.children ?? []) as Obj[]) walk(c, `${address}/${idOf(c)}`, depth + 1)
  }
  for (const t of (project.tracks ?? []) as Obj[]) walk(t, idOf(t)!, 0)
  if (isObj(project.master)) walk(project.master, 'master', 0)
  return lines.join('\n')
}

// The zones of a sampler are many and all alike, so a part that holds more than one group only tells how many there are.
function condensed(x: Json): Json {
  if (Array.isArray(x)) return x.map(condensed)
  if (!isObj(x)) return x
  if (x.type === 'sampler' && Array.isArray(x.groups))
    return { ...x, groups: (x.groups as Obj[]).map(g => Array.isArray(g.zones) && g.zones.length > 3 ? { ...g, zones: `${g.zones.length} zones. Read them with the address of the group, which ends with "/${g.id}"` } : g) }
  return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, condensed(y)]))
}

const note = (key: number) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][key % 12]}${Math.floor(key / 12) - 1}`

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
const picture = (data: Uint8Array, mimeType: string): Content => ({ type: 'image', data: Buffer.from(data).toString('base64'), mimeType })

export function studio(projects: Projects, library: Library, bringer: Bringer, plugins: () => Plugins | undefined, by: string, url: string, format: string) {
  const server = new McpServer({ name: 'offscreen', version: '0.1.0' }, { instructions })
  const id = z.string().describe('The id of the project, from list_projects')
  const text = (t: string) => ({ content: [{ type: 'text', text: t }] as Content[] })
  // Mistakes go back to Claude with their explanation. Anything else is a fault of the server and stays in its log.
  const tool = <S extends z.ZodObject>(name: string, title: string, description: string, input: S, kind: 'read' | 'change' | 'replace', run: (a: z.infer<S>) => Promise<string | ReturnType<typeof text>>) =>
    server.registerTool(name, { title, description, inputSchema: input, annotations: { readOnlyHint: kind === 'read', destructiveHint: kind === 'replace', openWorldHint: false } }, (async (a: z.infer<S>) => {
      try { const r = await run(a); return typeof r === 'string' ? text(r) : r }
      catch (e) {
        if (!(e instanceof Mistake)) console.error(e)
        return { ...text(e instanceof Mistake ? e.message : 'Something went wrong in the server. Its log has the details. If this was a render, try a shorter part: up to 19 seconds with a spectrogram.'), isError: true }
      }
    }) as never)

  tool('list_projects', 'List projects', 'Lists all projects, the last changed first.', z.object({}), 'read', async () =>
    (await projects.list()).map(p => `${p.id}: ${p.name}, ${p.seconds} s`).join('\n') || 'There are no projects yet.')

  tool('create_project', 'Create a project', 'Creates an empty project with a limiter on the master.', z.object({
    id: z.string().describe('Small letters, digits and dashes'), name: z.string(), length_seconds: z.number().positive(), bpm: z.number().positive().default(120), fps: z.number().positive().default(24),
  }), 'change', async a => {
    await projects.create(a.id, { offscreen: 1, name: a.name, fps: a.fps, length_seconds: a.length_seconds, tempo: [{ beat: 0, bpm: a.bpm }], master: { inserts: [{ type: 'limiter', ceiling_db: -1 }] }, tracks: [] })
    return `Created ${a.id}.`
  })

  tool('copy_project', 'Copy a project', 'Makes a new project with the same content, recordings, film and plugin sounds, and leaves the first one as it is. Use it before a large change, so that the person can compare both. The history of the copy begins anew.', z.object({
    project: id, new_id: z.string().describe('Small letters, digits and dashes'), name: z.string().max(200).describe('The name of the copy'),
  }), 'change', async a => { await projects.copy(await projects.get(a.project), by, a.new_id, a.name); return `Copied ${a.project} to ${a.new_id}.` })

  tool('read_format', 'Read the project format', 'Explains how a project is written: layers, settings, curves, modulators, patterns, drums and MIDI.', z.object({}), 'read', async () => format)

  tool('read_catalogue', 'Read the catalogue', 'Lists the sources, effects and modulators with their settings, ranges and units, and a starter drum kit.', z.object({
    section: z.enum(['layer', 'place', 'send', 'sources', 'oscillator', 'sampler_group', 'effects', 'equaliser_band', 'modulators', 'drum_kit']).optional(),
  }), 'read', async a => {
    const all = await projects.sound.catalogue()
    return JSON.stringify(a.section ? all[a.section] : { ...all, drum_kit: 'Ask for this section to see it.' })
  })

  tool('read_project', 'Read a project', 'Gives an outline of the project, or the full JSON of one part if you give its address.', z.object({
    project: id, address: z.string().optional().describe('Such as "boom/body", "patterns/beat" or "tempo"'),
  }), 'read', async a => {
    const { data } = await projects.get(a.project)
    if (!a.address) return outline(data)
    const part = JSON.stringify(condensed(read(data, a.address)))
    if (part.length > 100_000) throw new Mistake(`this part is too long to read at once (${part.length} characters). Ask for something inside it`)
    return part
  })

  tool('edit_project', 'Edit a project', `Changes a project. All operations are done together, or none if one has a mistake.
"set" changes a value: a number for a setting keeps its curve and modulators, and "boom/level_db/curve" sets a curve. "unset" goes back to the default.
"add" puts an item into a list such as "tracks", "patterns", "boom/children", "boom/inserts", "boom/sends", "boom/clips", "boom/source/placements" or "boom/level_db/modulators".
"remove" takes an item out, and "move" puts it into another place or list.`, z.object({
    project: id, label: z.string().max(200).describe('What this edit does, in a few words for the history'), operations: z.array(operation).min(1).max(5000),
  }), 'change', async a => `Done. ${short(await (await projects.get(a.project)).edit(by, a.label, a.operations))}`)

  tool('list_instruments', 'List the instruments of the library', 'Lists the instruments that the sampler can play, with their range, and the keys that switch between ways to play, such as bowed and plucked. Notes outside the range are silent. With "free" it lists instead what bring_instrument can add to the library.', z.object({
    search: z.string().max(100).optional().describe('Only those with these words in their name or the name of their collection'),
    free: z.boolean().default(false).describe('List the instruments of free collections that are not in the library yet'),
  }), 'read', async a => {
    const words = (a.search ?? '').toLowerCase().split(/\s+/).filter(Boolean), fits = (all: string) => words.every(w => all.toLowerCase().includes(w)), packs = await library.packs()
    const more = offers.filter(o => fits(`${o.pack} ${o.from.name} ${o.id} ${o.name}`) && !packs.some(p => p.id === o.pack && p.instruments.some(i => i.id === o.id)))
    if (a.free) return more.map((o, i) => `${o.pack === more[i - 1]?.pack ? '' : `${o.from.name} (${o.from.licence})\n`}  ${o.pack}/${o.id}: ${o.name}`).join('\n') || 'No free instrument that is missing in the library has these words in its name.'
    const lines = packs.flatMap(p => {
      const found = p.instruments.filter(i => fits(`${p.id} ${p.name} ${i.id} ${i.name} ${i.switches.map(s => s.name).join(' ')}`))
      return found.length ? [`${p.name}${p.licence ? ` (${p.licence})` : ''}`, ...found.map(i => `  ${p.id}/${i.id}: ${i.name}, ${note(i.keys[0])} to ${note(i.keys[1])}, ${(i.bytes / 1e6).toFixed(1)} MB${i.switches.length ? `. ${i.switches.map(s => `${note(s.key)} (${s.key}): ${s.name}`).join(', ')}` : ''}`)] : []
    })
    if (!lines.length) lines.push(words.length ? 'No instrument of the library has these words in its name.' : 'The library is empty.')
    if (more.length) lines.push(`${more.length} more ${more.length > 1 ? 'are' : 'is'} free to bring in. Ask again with "free" to see ${more.length > 1 ? 'them' : 'it'}.`)
    return lines.join('\n')
  })

  tool('bring_instrument', 'Bring a free instrument into the library', `Puts an instrument of a free collection into the library, which all projects share. Then add_instrument can put it on a track.
A large one arrives over several calls: call it again with the same instrument until the answer says that it is in the library. Bring one at a time, and only those that you need, because the storage is limited. The names that end with "every way to play" are the largest.`, z.object({
    instrument: z.string().describe('From list_instruments with "free", such as "vsco-2-community-edition/tuba-sustained"'),
  }), 'change', async a => {
    const [pack, name, ...more] = a.instrument.split('/')
    if (!pack || !name || more.length) throw new Mistake('an instrument is written like "vsco-2-community-edition/tuba-sustained"')
    if ((await library.packs()).some(p => p.id === pack && p.instruments.some(i => i.id === name))) return `${a.instrument} is in the library already.`
    const { name: title, have, of, remarks, done } = await bringer.bring(pack, name), notes = remarks.length ? ` ${remarks.join('. ')}.` : ''
    if (!done) return `${title}: ${have} of ${of} recordings have arrived.${notes} Call bring_instrument again with the same instrument to go on.`
    const known = (await library.packs()).find(p => p.id === pack)!.instruments.find(i => i.id === name)!
    return `${title} is in the library as ${a.instrument}: ${note(known.keys[0])} to ${note(known.keys[1])}, ${(known.bytes / 1e6).toFixed(1)} MB.${notes}`
  })

  tool('add_instrument', 'Put an instrument on a track', 'Makes a new track that plays an instrument of the library, or gives it to a track that exists, which keeps its notes. Afterwards every setting of its groups can be changed with edit_project, and it plays notes and patterns like a synth.', z.object({
    project: id, instrument: z.string().describe('From list_instruments, such as "vsco-2/violin"'),
    track: z.string().optional().describe('The address of a track that exists. By default a new one is made'), into: z.string().optional().describe('The address of the group for the new track'),
    groups: z.array(z.string()).optional().describe('Only these groups of the instrument, for example one way to play. By default all'),
  }), 'change', async a => {
    const project = await projects.get(a.project), [pack, name, ...more] = a.instrument.split('/')
    if (!pack || !name || more.length) throw new Mistake('an instrument is written like "vsco-2/violin"')
    const found = await library.instrument(pack, name), source = structuredClone(found.source)
    if (a.groups) {
      const all = source.groups as Obj[], unknown = a.groups.find(g => !all.some(x => x.id === g))
      if (unknown !== undefined) throw new Mistake(`${found.name} has no group "${unknown}". It has ${all.map(g => g.id).join(', ')}`)
      source.groups = all.filter(g => a.groups!.includes(String(g.id)))
      if (source.groups.length === 1) { delete (source.groups[0] as Obj).switch; delete source.switch }  // nothing is left to switch
    }
    let edit, at = a.track
    if (at) {
      const layer = read(project.data, at)
      if (!isObj(layer)) throw new Mistake(`"${at}" is not a track`)
      const old = isObj(layer.source) ? layer.source : {}
      for (const k of ['notes', 'placements', 'controls', 'midi']) if (old[k] !== undefined) source[k] = old[k]
      edit = await project.edit(by, `Play ${found.name}`, [{ op: 'set', at: `${at}/source`, value: source }])
    } else {
      const to = a.into ? `${a.into}/children` : 'tracks'
      edit = await project.edit(by, `Add ${found.name}`, [{ op: 'add', to, item: { name: found.name, source } }])
      const [op] = edit.ops
      at = `${a.into ? `${a.into}/` : ''}${op.op === 'add' ? op.item.id : ''}`
    }
    const { keys, switches } = about(source)
    return `Done. ${short(edit)}\nThe track is "${at}". It plays ${note(keys[0])} to ${note(keys[1])}.${switches.length ? ` A note on one of these keys switches how it is played from then on, and is silent itself: ${switches.map(s => `${note(s.key)} ${s.name}`).join(', ')}.` : ''}`
  })

  const padsOf = (data: Obj, track?: string): Record<string, number> => {
    if (!track) return {}
    const t = read(data, track)
    if (!isObj(t) || !isObj(t.source) || t.source.type !== 'drums') throw new Mistake(`"${track}" is not a drum track`)
    return Object.fromEntries(((t.children ?? []) as Obj[]).filter(c => c.key !== undefined).map(c => [idOf(c)!, Number(c.key)]))
  }
  const drums = z.string().optional().describe('The address of a drum track, to write the ids of its pads instead of pitches: "kick:1 snare:1"')

  tool('write_pattern', 'Write a pattern', `Writes the notes of a pattern in a short form, instead of one JSON object for each note. A new id makes a new pattern. For a pattern that exists, the notes are replaced and its controls stay. Then place it on a track with edit_project, in "<track>/source/placements".
Each voice is a line of notes that follow each other from beat 0: "A3:1@.55 D4:2.5 r:.5 | [D4 F4 A4]:4 |".
"D4:1.5@.8" is a pitch, a length in beats (a quarter note is 1, a triplet eighth 1/3) and a velocity up to 1. Length and velocity stay the same until the next one is written. "r" is a rest and "[D4 F4]" a chord. C4 is MIDI note 60.
"|" is the end of a bar. It is checked, so write it to find mistakes in counting.`, z.object({
    project: id, pattern: z.string().regex(/^[\w.-]{1,64}$/).describe('The id of the pattern'), name: z.string().max(100).optional(),
    voices: z.array(z.string().max(50_000)).min(1).max(32), beats: z.number().positive().optional().describe('The length of the pattern. By default the longest voice, up to the end of its bar'),
    gate: z.number().min(0.05).max(1).default(1).describe('How much of its length each note sounds. 0.5 is staccato'), drums,
  }), 'change', async a => {
    const project = await projects.get(a.project), bar = barOf(project.data.signatures), { notes, beats: longest } = readNotes(a.voices, bar, padsOf(project.data, a.drums))
    const beats = a.beats ?? Math.max(1, Math.ceil(longest / bar - 1e-3)) * bar
    if (longest > beats + 1e-3) throw new Mistake(`the longest voice has ${longest} beats, and the pattern only ${beats}`)
    for (const n of notes) n.beats = Math.round(Number(n.beats) * a.gate * 1e4) / 1e4
    const old = ((project.data.patterns ?? []) as Obj[]).find(p => p.id === a.pattern)
    const item: Obj = { ...old, id: a.pattern, ...(a.name ? { name: a.name } : {}), beats, notes }
    const edit = await project.edit(by, `${old ? 'Rewrite' : 'Write'} the pattern ${a.name ?? old?.name ?? a.pattern}`, [old ? { op: 'set', at: `patterns/${a.pattern}`, value: item } : { op: 'add', to: 'patterns', item }])
    return `Done. ${short(edit)}\npatterns/${a.pattern}: ${beats} beats, ${notes.length} notes`
  })

  tool('read_pattern', 'Read a pattern', 'Gives the notes of a pattern in the short form of write_pattern, one line for each voice. Notes that overlap are in different voices.', z.object({
    project: id, pattern: z.string().describe('The id of the pattern'), drums,
  }), 'read', async a => {
    const { data } = await projects.get(a.project), p = ((data.patterns ?? []) as Obj[]).find(p => p.id === a.pattern)
    if (!p) throw new Mistake(`there is no pattern "${a.pattern}"`)
    const controls = ((p.controls ?? []) as Obj[]).map(idOf)
    return [`${p.id}: ${p.beats} beats${controls.length ? `, moves ${controls.join(', ')}` : ''}`, ...writeNotes((p.notes ?? []) as Json[], barOf(data.signatures), padsOf(data, a.drums))].join('\n')
  })

  tool('read_history', 'Read the history', 'Lists the last edits, by the person and by Claude.', z.object({ project: id, count: z.number().int().min(1).max(500).default(30) }), 'read', async a =>
    (await projects.get(a.project)).edits.slice(-a.count).map(short).join('\n') || 'There are no edits yet.')

  tool('undo_edit', 'Undo one edit', 'Takes back one edit and leaves the others. It refuses if a later edit changed the same place. The undo is an edit too, so it can be undone.', z.object({
    project: id, edit: z.number().int(), force: z.boolean().default(false).describe('Undo even if that loses a later change. Ask the person first'),
  }), 'change', async a => `Done. ${short(await (await projects.get(a.project)).undo(by, a.edit, a.force))}`)

  tool('restore_version', 'Restore a version', 'Brings the whole project back to how it was right after an edit. Later edits are taken back, also those of the person, so ask first.', z.object({
    project: id, edit: z.number().int().min(0).describe('0 is the beginning'),
  }), 'replace', async a => `Done. ${short(await (await projects.get(a.project)).restore(by, a.edit))}`)

  tool('import_midi', 'Import a MIDI file', 'Adds a MIDI file: one track and one pattern for each of its tracks. An empty project also takes its tempo.', z.object({
    project: id, name: z.string().max(100), data: z.base64().describe('The file, in base64'), at_seconds: z.number().min(0).default(0),
    own_tempo: z.boolean().default(false).describe('Keep the timing of the file instead of following the tempo of the project'),
    track: z.string().optional().describe('Puts the notes on this synth, drum or plugin track, instead of making new tracks'),
  }), 'change', async a => {
    const { edit, remarks } = await projects.importMidi(await projects.get(a.project), by, a.name, Buffer.from(a.data, 'base64'), { seconds: a.at_seconds, ownTempo: a.own_tempo, ...(a.track ? { track: a.track } : {}) })
    return `Done. ${short(edit)}\n${remarks}`
  })

  tool('export_midi', 'Export a MIDI file', 'Writes the notes that are not muted to a MIDI file: all of them, one track or one pattern.', z.object({
    project: id, track: z.string().optional().describe('The address of a track'), pattern: z.string().optional().describe('The id of a pattern'),
  }), 'read', async a => {
    const project = await projects.get(a.project), part = { ...(a.track && { track: a.track }), ...(a.pattern && { pattern: a.pattern }) }
    const data = Buffer.from(await projects.sound.exportMidi(project.id, project.data, part)).toString('base64'), asked = String(new URLSearchParams(part))
    return { content: [{ type: 'text', text: `The person can download it at ${url}/api/projects/${project.id}/midi${asked && `?${asked}`}` }, { type: 'resource', resource: { uri: `offscreen://${project.id}/notes.mid`, mimeType: 'audio/midi', blob: data } }] } as never
  })

  tool('render', 'Render, measure and analyse', `Calculates a WAV file of the film or of a part, and measures its loudness, peak and silences. The person can open the link to listen.
With "headphones", every track is heard from its place around the head ("azimuth_deg", "elevation_deg", "distance_m" and "width_deg"), for a person who wears headphones. Without it the file is the stereo mix, where these four settings change nothing.
With "track", only that track, group, bus or layer is heard: after its own effects, level and pan, and before the groups around it, the sends to other buses and the master with its limiter. Mutes and solos of the project don't matter then, and nothing in the project changes. To hear a track with its reverb, render the bus too.
"analysis" adds numbers about one note, chosen among those that sound alone ("analysed" tells when it plays): the fundamental and its nearest note (C4 is MIDI note 60), the note that the project writes there, up to 16 harmonics in dB against the fundamental, which can be weaker than they are, and the attack from 10 to 90 % of the highest level. For a chord or a mix they are null. "brightness_hz", the centre of the power spectrum, is about everything rendered. To judge an instrument, render one track around a single long note.
"spectrogram" adds a picture of the spectrum over time, from 20 Hz to 20 kHz, always from -100 to 0 dB, so that two pictures can be compared.
"waiting_plugins" are layers whose sound the studio PC has not sent yet: "missing" is silent, and "old" plays an earlier version. Don't take them for silence, and render again later.`, z.object({
    project: id, track: z.string().min(1).optional().describe('The address of one track, group, bus or layer, such as "horns" or "percussion/taiko-low". Without it, the whole mix'),
    from: z.number().min(0).optional().describe('Seconds'), to: z.number().positive().optional(),
    analysis: z.boolean().default(false).describe('Also give pitch, harmonics, brightness and attack'), spectrogram: z.boolean().default(false).describe('Also give a picture of the spectrum'),
    headphones: z.boolean().default(false).describe('Put every track at its place around the head. Not with stems'),
    stems: z.boolean().default(false).describe('Also write each track, group and bus. Not on Cloudflare: render one "track" at a time there'),
  }), 'change', async ({ project: name, ...a }) => {
    const project = await projects.get(name), { file, stems, measured: m, waiting, heard } = await projects.render(project, a)
    const words = JSON.stringify({ listen: url + file, stems: stems.map(s => url + s), ...(a.track ? { track: a.track } : {}), ...(a.headphones ? { headphones: true } : {}), starts_at: a.from ?? 0,
      seconds: m.seconds, loudness_lufs: m.loudness, peak_db: m.peak, loudest_3_seconds: m.loudest, silences: m.silences, ...(waiting.length ? { waiting_plugins: waiting } : {}), ...(heard?.analysis ? { analysis: heard.analysis } : {}) })
    return { content: [{ type: 'text', text: words }, ...(heard?.spectrogram ? [picture(heard.spectrogram, 'image/png')] : [])] }
  })

  tool('measure_tracks', 'Measure tracks by section', `Compares how loud the tracks are in each section, in one table and without writing files. Use it to balance a mix: it shows which part leads, what is buried, and how much the sections differ.
Each number is the loudness in LUFS, and "-" is silence. "mix" is everything together, with its highest peak in dB. A track is measured after its own effects, level and pan, and before the groups around it, its sends and the master, as in render with "track".
Without "sections", the scene markers of the project divide it, or it is one section. It works through the tracks for about 45 seconds and names those that are left: ask for these again.`, z.object({
    project: id, tracks: z.array(z.string().min(1)).min(1).max(60).optional().describe('Addresses of tracks, groups, buses or layers. By default the mix and all outer tracks'),
    sections: z.array(z.object({ name: z.string().max(40), from: z.number().min(0), to: z.number().positive() })).min(1).max(16).optional().describe('In seconds. Each one lasts 1 second or more'),
  }), 'read', async a => {
    const project = await projects.get(a.project), { data } = project, end = Number(data.length_seconds)
    const scenes = ((data.markers ?? []) as Obj[]).filter(m => m.kind === 'scene' && Number(m.at_seconds) < end - 1).sort((x, y) => Number(x.at_seconds) - Number(y.at_seconds)).slice(0, 16)
    const sections = a.sections ?? (scenes.length ? scenes.map((m, i) => ({ name: String(m.name ?? idOf(m)), from: Number(m.at_seconds), to: Number(scenes[i + 1]?.at_seconds ?? end) })).filter(s => s.to - s.from >= 1) : [{ name: 'all', from: 0, to: end }])
    for (const s of sections) if (!(s.to - s.from >= 1)) throw new Mistake(`the section "${s.name}" lasts less than 1 second`)
    const asked = a.tracks?.map(t => (t === 'mix' ? '' : t)) ?? ['', ...((data.tracks ?? []) as Obj[]).map(t => idOf(t)!)]
    const { found, left, waiting } = await projects.measure(project, asked, sections)
    const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`, called = (t: string) => t || 'mix'
    return [row(['LUFS', ...sections.map(s => `${s.name} (${s.from}-${s.to} s)`), 'peak dB']), row(['---', ...sections.map(() => '---'), '---']),
      ...found.map(({ track, levels }) => { const peaks = levels.flatMap(l => l.peak ?? []); return row([called(track), ...levels.map(l => l.loudness ?? '-'), peaks.length ? Math.max(...peaks) : '-']) }),
      ...(left.length ? [`Not measured yet: ${left.map(called).join(', ')}`] : []),
      ...(waiting.length ? [`Waiting for the studio PC, so don't take these for silence: ${waiting.map(w => `${w.path} (${w.state})`).join(', ')}`] : [])].join('\n')
  })

  const pc = () => { const p = plugins(); if (!p) throw new Mistake('the server is still starting. Try again'); return p }
  const named = (p: Obj) => `${p.name}${p.maker ? ` (${p.maker})` : ''}: ${p.plugin}, ${p.problem ? `does not work: ${p.problem}` : p.instrument ? 'instrument' : 'effect'}`
  const holds = (x: Json | undefined, words: string) => String(x ?? '').toLowerCase().includes(words.toLowerCase())

  tool('list_plugins', 'List the plugins', 'Lists the VST 3 plugins of the studio PC with their class, which a project calls "plugin". The PC must be on, with the plugin program connected.', z.object({
    search: z.string().optional().describe('A part of the name or the maker'),
  }), 'read', async a => {
    const { computer, searching, plugins: all } = await pc().list(), found = all.filter(p => !a.search || holds(p.name, a.search) || holds(p.maker, a.search))
    return `${found.length} of ${all.length} plugins on ${computer}${searching ? ', which is still searching for more' : ''}\n${found.map(named).join('\n')}`
  })

  tool('read_plugin_parameters', 'Read the parameters of a plugin', `Lists what can be moved in a plugin of the studio PC. "number" is what a project uses in "parameters", and values go from 0 to 1. "reads" shows how evenly spaced values from 0 to 1 are written, and "default" is the value of a fresh plugin.
With "project" and "address", "in_project" is the value that the project sets. A parameter without it is where the saved sound ("state") or the default leaves it, and the PC can't tell that value yet: look at the window with see_plugin_window.`, z.object({
    plugin: z.string().optional().describe('The class or the name, from list_plugins'), project: id.optional(), address: z.string().optional().describe('A plugin in the project instead, such as "strings/source/synth"'),
    search: z.string().optional().describe('A part of the name'), group: z.string().optional().describe('A part of the name of the group'),
    first: z.number().int().min(0).default(0).describe('How many to pass over'), count: z.number().int().min(1).max(500).default(100),
  }), 'read', async a => {
    if (a.plugin ? a.project || a.address : !(a.project && a.address)) throw new Mistake('give either "plugin", or "project" and "address"')
    let wanted = a.plugin ?? '', set: Obj = {}
    if (a.project && a.address) {
      const p = read((await projects.get(a.project)).data, a.address)
      if (!isObj(p) || typeof p.plugin !== 'string') throw new Mistake(`there is no plugin at "${a.address}"`)
      wanted = p.plugin
      if (isObj(p.parameters)) set = p.parameters
    } else if (!/^[0-9a-f]{32}$/i.test(wanted)) {
      const all = (await pc().list()).plugins, exact = all.filter(p => String(p.name).toLowerCase() === wanted.toLowerCase()), found = exact.length ? exact : all.filter(p => holds(p.name, wanted))
      if (found.length !== 1) throw new Mistake(found.length ? `several plugins are called like this. Choose a class:\n${found.slice(0, 20).map(named).join('\n')}` : `there is no plugin called "${wanted}" on the computer`)
      wanted = String(found[0].plugin)
    }
    const all = await pc().parameters(wanted), found = all.filter(p => (!a.search || holds(p.name, a.search)) && (!a.group || holds(p.group, a.group))), shown = found.slice(a.first, a.first + a.count)
    const lines = shown.map(p => JSON.stringify({ number: p.id, name: p.name, group: p.group, unit: p.unit, default: p.initial, steps: p.steps, reads: p.reads, in_project: set[String(p.id)] }))
    return `${all.length} parameters, ${found.length} fit, ${shown.length} shown${shown.length ? ` from ${a.first}` : ''}\n${lines.join('\n')}`
  })

  tool('see_plugin_window', 'See the window of a plugin', 'Gives a picture of the window of a plugin in a project, with the settings of its sound. The window opens on the screen of the studio PC and closes again, unless somebody uses it. The PC must be on and unlocked, with the plugin program connected. A large plugin can take a minute to open the first time.', z.object({
    project: id, address: z.string().describe('Of the plugin, such as "strings/source/synth"'),
  }), 'change', async a => {
    const { wide, high, data } = await pc().picture(await projects.get(a.project), a.address)
    return { content: [{ type: 'text', text: `The window of ${a.address}, ${wide} x ${high}` }, picture(data, 'image/jpeg')] }
  })

  tool('use_plugin_window', 'Use the window of a plugin', `Clicks, drags, scrolls and types in the window of a plugin in a project, and gives a picture of it afterwards. Use it for what read_plugin_parameters doesn't list, such as choosing a preset. What it changes in the sound is saved in the project, as one edit in the history that can be undone.
It moves the real mouse of the studio PC, so do no more than the task needs, and stay away from buttons that buy, install, sign in, or save or delete files. "x" and "y" are in the pixels of the last picture, at the size that its text gives. See the window first, and look at each answer before the next steps, because lists and menus move.
The window stays open between calls, so set "close" with the last steps. A sound can go on loading for a while: wait, and look again, before you render.`, z.object({
    project: id, address: z.string().describe('Of the plugin, such as "strings/source/synth"'),
    steps: z.array(step).max(30).default([]).describe('Done one after the other'), close: z.boolean().default(false).describe('Close the window afterwards'),
  }), 'change', async a => {
    if (a.steps.reduce((sum, s) => sum + (s.do === 'wait' ? s.seconds : 0), 0) > 20) throw new Mistake('wait for 20 seconds at most in one call')
    const { wide, high, data } = await pc().picture(await projects.get(a.project), a.address, a.steps, a.close)
    return { content: [{ type: 'text', text: `The window of ${a.address}, ${wide} x ${high}${a.close ? ', which is closed now' : ''}` }, picture(data, 'image/jpeg')] }
  })
  return server
}

// The part of engine/README.md that explains how a project is written.
export const formatIn = (readme: string) =>
  readme.slice(readme.indexOf('## A project'), readme.indexOf('## MIDI files')) + readme.slice(readme.indexOf('## Order inside a layer'), readme.indexOf('## What it guarantees'))
