// What Claude can ask for, through MCP.
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { idOf, isObj, type Json, Mistake, type Obj, read } from './address.ts'
import { operation } from './messages.ts'
import type { Plugins } from './plugins.ts'
import type { Projects } from './projects.ts'
import type { Edit } from './store.ts'

const instructions = `Offscreen is an audio studio for the soundtracks and sound effects of films.
A project is a JSON document. Every part has an address made of ids from the outside in, such as "boom/body/compressor/threshold_db".
Read the format with read_format before the first edit, and the project with read_project. Change anything with edit_project.
Every edit is checked by the engine, kept in a history and heard at once by the person who has the project open.
You cannot hear the result, but render measures it, for the whole mix or for one "track". Its "analysis" gives the pitch, harmonics, brightness and attack of a note, and its "spectrogram" is a picture of the sound over time. Use them to check a timbre or a part, and ask the person to listen for the rest.
Plugins run on the studio PC of the person. When it is connected, list_plugins and read_plugin_parameters tell what they can do, and see_plugin_window shows the window of one.`

const short = (e: Edit) => `${e.n}. ${e.label} (${e.by}, ${e.at.slice(0, 16).replace('T', ' ')} UTC)${e.undoes ? `, undoes ${e.undoes.join(', ')}` : ''}`

function outline(project: Obj): string {
  const n = (x: Json | undefined) => (isObj(x) ? `${x.value ?? 'default'}${x.curve ? ' + curve' : ''}${x.modulators ? ` + ${(x.modulators as Json[]).map(m => `${idOf(m)}`).join(', ')}` : ''}` : String(x))
  const lines = [`${project.name ?? 'Untitled'}: ${project.length_seconds} s, tempo ${JSON.stringify(project.tempo ?? [{ beat: 0, bpm: 120 }])}`]
  for (const p of (project.patterns ?? []) as Obj[]) lines.push(`pattern patterns/${p.id}: ${p.beats} beats, ${((p.notes ?? []) as Json[]).length} notes`)
  const walk = (o: Obj, address: string, depth: number) => {
    const facts: string[] = []
    if (isObj(o.source)) {
      const s = o.source, count = (k: string, what: string) => (Array.isArray(s[k]) ? `, ${(s[k] as Json[]).length} ${what}` : '')
      facts.push(`${s.type}${s.type === 'file' ? ` ${s.file}` : ''}${count('notes', 'notes')}${count('placements', 'placements')}`)
    }
    for (const k of ['start', 'level_db', 'pan', 'key']) if (o[k] !== undefined) facts.push(`${k} ${n(o[k])}`)
    for (const k of ['clips', 'inserts', 'sends']) if (Array.isArray(o[k]) && o[k].length) facts.push(`${k}: ${o[k].map(idOf).join(', ')}`)
    for (const k of ['mute', 'solo']) if (o[k]) facts.push(k)
    lines.push(`${'  '.repeat(depth)}${address}: ${facts.join('; ') || 'empty'}`)
    for (const c of (o.children ?? []) as Obj[]) walk(c, `${address}/${idOf(c)}`, depth + 1)
  }
  for (const t of (project.tracks ?? []) as Obj[]) walk(t, idOf(t)!, 0)
  if (isObj(project.master)) walk(project.master, 'master', 0)
  return lines.join('\n')
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
const picture = (data: Uint8Array, mimeType: string): Content => ({ type: 'image', data: Buffer.from(data).toString('base64'), mimeType })

export function studio(projects: Projects, plugins: () => Plugins | undefined, by: string, url: string, format: string) {
  const server = new McpServer({ name: 'offscreen', version: '0.1.0' }, { instructions })
  const id = z.string().describe('The id of the project, from list_projects')
  const text = (t: string) => ({ content: [{ type: 'text', text: t }] as Content[] })
  // Mistakes go back to Claude with their explanation. Anything else is a fault of the server and stays in its log.
  const tool = <S extends z.ZodObject>(name: string, title: string, description: string, input: S, kind: 'read' | 'change' | 'replace', run: (a: z.infer<S>) => Promise<string | ReturnType<typeof text>>) =>
    server.registerTool(name, { title, description, inputSchema: input, annotations: { readOnlyHint: kind === 'read', destructiveHint: kind === 'replace', openWorldHint: false } }, (async (a: z.infer<S>) => {
      try { const r = await run(a); return typeof r === 'string' ? text(r) : r }
      catch (e) {
        if (!(e instanceof Mistake)) console.error(e)
        return { ...text(e instanceof Mistake ? e.message : 'Something went wrong in the server. Its log has the details.'), isError: true }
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

  tool('read_format', 'Read the project format', 'Explains how a project is written: layers, settings, curves, modulators, patterns, drums and MIDI.', z.object({}), 'read', async () => format)

  tool('read_catalogue', 'Read the catalogue', 'Lists the sources, effects and modulators with their settings, ranges and units, and a starter drum kit.', z.object({
    section: z.enum(['layer', 'send', 'sources', 'oscillator', 'effects', 'equaliser_band', 'modulators', 'drum_kit']).optional(),
  }), 'read', async a => {
    const all = await projects.sound.catalogue()
    return JSON.stringify(a.section ? all[a.section] : { ...all, drum_kit: 'Ask for this section to see it.' })
  })

  tool('read_project', 'Read a project', 'Gives an outline of the project, or the full JSON of one part if you give its address.', z.object({
    project: id, address: z.string().optional().describe('Such as "boom/body", "patterns/beat" or "tempo"'),
  }), 'read', async a => {
    const { data } = await projects.get(a.project)
    if (!a.address) return outline(data)
    const part = JSON.stringify(read(data, a.address))
    if (part.length > 100_000) throw new Mistake(`this part is too long to read at once (${part.length} characters). Ask for something inside it`)
    return part
  })

  tool('edit_project', 'Edit a project', `Changes a project. All operations are done together, or none if one has a mistake.
"set" changes a value: a number for a setting keeps its curve and modulators, and "boom/level_db/curve" sets a curve. "unset" goes back to the default.
"add" puts an item into a list such as "tracks", "patterns", "boom/children", "boom/inserts", "boom/sends", "boom/clips", "boom/source/placements" or "boom/level_db/modulators".
"remove" takes an item out, and "move" puts it into another place or list.`, z.object({
    project: id, label: z.string().max(200).describe('What this edit does, in a few words for the history'), operations: z.array(operation).min(1).max(5000),
  }), 'change', async a => `Done. ${short(await (await projects.get(a.project)).edit(by, a.label, a.operations))}`)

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
With "track", only that track, group, bus or layer is heard: after its own effects, level and pan, and before the groups around it, the sends to other buses and the master with its limiter. Mutes and solos of the project don't matter then, and nothing in the project changes. To hear a track with its reverb, render the bus too.
"analysis" adds numbers about one note, chosen among those that sound alone ("analysed" tells when it plays): the fundamental and its nearest note (C4 is MIDI note 60), the note that the project writes there, up to 16 harmonics in dB against the fundamental, which can be weaker than they are, and the attack from 10 to 90 % of the highest level. For a chord or a mix they are null. "brightness_hz", the centre of the power spectrum, is about everything rendered. To judge an instrument, render one track around a single long note.
"spectrogram" adds a picture of the spectrum over time, from 20 Hz to 20 kHz, always from -100 to 0 dB, so that two pictures can be compared.
"waiting_plugins" are layers whose sound the studio PC has not sent yet: "missing" is silent, and "old" plays an earlier version. Don't take them for silence, and render again later.`, z.object({
    project: id, track: z.string().min(1).optional().describe('The address of one track, group, bus or layer, such as "horns" or "percussion/taiko-low". Without it, the whole mix'),
    from: z.number().min(0).optional().describe('Seconds'), to: z.number().positive().optional(),
    analysis: z.boolean().default(false).describe('Also give pitch, harmonics, brightness and attack'), spectrogram: z.boolean().default(false).describe('Also give a picture of the spectrum'),
    stems: z.boolean().default(false).describe('Also write each track, group and bus. Not on Cloudflare: render one "track" at a time there'),
  }), 'change', async ({ project: name, ...a }) => {
    const project = await projects.get(name), { file, stems, measured: m, waiting, heard } = await projects.render(project, a)
    const words = JSON.stringify({ listen: url + file, stems: stems.map(s => url + s), ...(a.track ? { track: a.track } : {}), starts_at: a.from ?? 0,
      seconds: m.seconds, loudness_lufs: m.loudness, peak_db: m.peak, loudest_3_seconds: m.loudest, silences: m.silences, ...(waiting.length ? { waiting_plugins: waiting } : {}), ...(heard?.analysis ? { analysis: heard.analysis } : {}) })
    return { content: [{ type: 'text', text: words }, ...(heard?.spectrogram ? [picture(heard.spectrogram, 'image/png')] : [])] }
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
  return server
}

// The part of engine/README.md that explains how a project is written.
export const formatIn = (readme: string) =>
  readme.slice(readme.indexOf('## A project'), readme.indexOf('## MIDI files')) + readme.slice(readme.indexOf('## Order inside a layer'), readme.indexOf('## What it guarantees'))
