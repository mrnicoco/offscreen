// What Claude can ask for, through MCP.
import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { idOf, isObj, type Json, Mistake, type Obj, read } from './address.ts'
import { operation } from './messages.ts'
import type { Projects } from './projects.ts'
import type { Edit } from './store.ts'

const instructions = `Offscreen is an audio studio for the soundtracks and sound effects of films.
A project is a JSON document. Every part has an address made of ids from the outside in, such as "boom/body/compressor/threshold_db".
Read the format with read_format before the first edit, and the project with read_project. Change anything with edit_project.
Every edit is checked by the engine, kept in a history and heard at once by the person who has the project open.
You cannot hear the result. Judge it with the measurements of render, and ask the person to listen.`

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

export function studio(projects: Projects, by: string, url: string, format: string) {
  const server = new McpServer({ name: 'offscreen', version: '0.1.0' }, { instructions })
  const id = z.string().describe('The id of the project, from list_projects')
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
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

  tool('render', 'Render and measure', 'Calculates a WAV file of the film or of a part, and measures its loudness, peak and silences. The person can open the link to listen.', z.object({
    project: id, from: z.number().min(0).optional().describe('Seconds'), to: z.number().positive().optional(), stems: z.boolean().default(false).describe('Also write each track, group and bus'),
  }), 'change', async a => {
    const project = await projects.get(a.project), { file, stems, measured: m } = await projects.render(project, a)
    return JSON.stringify({ listen: url + file, stems: stems.map(s => url + s), starts_at: a.from ?? 0,
      seconds: m.seconds, loudness_lufs: m.loudness, peak_db: m.peak, loudest_3_seconds: m.loudest, silences: m.silences })
  })
  return server
}

// The part of engine/README.md that explains how a project is written.
export const formatIn = (readme: string) =>
  readme.slice(readme.indexOf('## A project'), readme.indexOf('## MIDI files')) + readme.slice(readme.indexOf('## Order inside a layer'), readme.indexOf('## What it guarantees'))
