// Answers the browser and Claude, on any machine that has the web's Request and Response.
import { createMcpHandler } from '@modelcontextprotocol/server'
import { Access, body, send } from './access.ts'
import { Mistake, type Obj } from './address.ts'
import { Bringer } from './instruments/bring.ts'
import { Library, soundPath } from './library.ts'
import type { Plugins } from './plugins.ts'
import { fileName, type Project, Projects, shared } from './projects.ts'
import type { RenderOptions, Sound, Store } from './store.ts'
import { formatIn, studio } from './tools.ts'
import { answer as answerVoice, type ClaudeSetup, question } from './voice.ts'

export type Setup = {
  url: string                                            // the public address
  password: string | undefined                           // without one, everybody who reaches the server is let in
  store: Store
  sound: Sound
  plugins: () => Plugins | undefined                     // what is known of the computer with the plugins
  claude?: ClaudeSetup                                   // to understand free speech in the car
  readme: string                                         // engine/README.md
  page: (path: string) => Promise<Response | undefined>  // the files of the interface
}

const isLocal = (host: string) => ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(host)
const types: Record<string, string> = { wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }
// What a page or the plugin program may put into a project.
const uploads: Record<string, { name: RegExp; wrong: string }> = {
  recordings: { name: /\.wav$/i, wrong: 'the engine only reads WAV files' },
  film: { name: /\.(mp4|mov|webm)$/i, wrong: 'the film must be an MP4, MOV or WebM file' },
  baked: { name: /^[0-9a-f]{32}\.wav$/, wrong: 'a bake is called after its key' },
  plugins: { name: /^[0-9a-f]{64}\.vstpreset$/, wrong: 'the settings of a plugin are called after their SHA-256' },
}
const readable = new Set(['recordings', 'film', 'renders', 'baked', 'plugins'])

export async function createApp({ url, password, store, sound, plugins, claude, readme, page }: Setup) {
  if (password !== undefined && password.length < 12) throw new Error('OFFSCREEN_PASSWORD needs 12 characters or more')
  const own = new URL(url), projects = new Projects(store, sound), library = new Library(projects), bringer = new Bringer(library, store), access = new Access(url, store, password), format = formatIn(readme)
  await access.load()
  const mcp = createMcpHandler(({ authInfo }) => studio(projects, library, bringer, plugins, access.clientName(authInfo?.clientId ?? ''), url, format), { maxRequestBodySize: 30e6 })

  // Refuses other sites that point their name at this server, and pages of other sites that call it.
  const known = (req: Request) => req.headers.get('host') === own.host || (password === undefined && isLocal(new URL(`http://${req.headers.get('host')}`).hostname))
  const ownPage = (req: Request) => {
    const from = req.headers.get('origin')
    return from === null || from === own.origin || (password === undefined && isLocal(new URL(from).hostname))
  }

  async function answer(req: Request): Promise<Response> {
    const at = new URL(req.url), path = at.pathname, q = at.searchParams
    if (path === '/health') return send(200, { ok: true })
    if (!known(req)) return send(403, { error: 'unknown host' })
    if (path.startsWith('/oauth/') || path.startsWith('/.well-known/') || (path === '/login' && ownPage(req))) {
      const answered = password === undefined ? undefined : await access.handle(req, at)
      if (answered) return answered
    }
    if (path === '/mcp') {
      const authInfo = access.connector(req)
      if (!authInfo) return access.refuse()
      if (password === undefined && !ownPage(req)) return send(403, { error: 'unknown origin' })
      return mcp.fetch(req, { authInfo })
    }
    const files = path.startsWith('/files/') || /^\/api\/projects\/[^/]+\/(recordings|film|baked|plugins)\/[^/]+$/.test(path) || (path.startsWith('/api/library') && req.method !== 'DELETE')
    if (!access.person(req) && !(files && access.connector(req))) return path === '/' || path === '/car' ? access.loginPage('', path) : send(401, { error: 'log in first' })
    if (req.method !== 'GET' && !ownPage(req)) return send(403, { error: 'unknown origin' })

    const parts = path.split('/').slice(1).map(p => { try { return decodeURIComponent(p) } catch { throw new Mistake('this address is not valid') } })
    if (path === '/api/catalogue') return send(200, await sound.catalogue())
    if (path === '/api/projects' && req.method === 'GET') return send(200, await projects.list())
    if (path === '/api/projects' && req.method === 'POST') {
      const j = JSON.parse(String(await body(req, 50e6))) as { id: string; project: Obj }
      return send(201, { id: (await projects.create(String(j.id), j.project)).id })
    }
    if (parts[0] === 'api' && parts[1] === shared) return instruments(req, q, parts.slice(2))
    if (parts[0] === 'files' && req.method === 'GET') {
      if (parts[1] === shared && parts.length === 4) return file(req, shared, soundPath(parts[2], parts[3]))
      const project = await projects.get(parts[1]), names = parts.slice(2)
      if (names.length < 2 || names.length > 3 || !readable.has(names[0])) throw new Mistake('there is no such file')
      return file(req, project.id, fileName(...names))
    }
    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const project = await projects.get(parts[2]), verb = `${req.method} ${parts[3] ?? ''}`
      if (verb === 'GET ') return send(200, { id: project.id, project: project.data, edits: project.edits.slice(-200).map(({ back, ops, ...e }) => e) })
      if (verb === 'GET midi') {
        const track = q.get('track') || undefined, pattern = q.get('pattern') || undefined, name = [project.id, ...(track ?? pattern ?? '').split('/')].filter(p => /^[\w-]+$/.test(p)).join('-')
        return new Response(await sound.exportMidi(project.id, project.data, { ...(track && { track }), ...(pattern && { pattern }) }) as Uint8Array<ArrayBuffer>,
          { headers: { 'content-type': 'audio/midi', 'content-disposition': `attachment; filename="${name}.mid"` } })
      }
      if (verb === 'GET sound' || verb === 'GET waveform') {
        if (!sound.strike || !sound.waveform) throw new Mistake('here the engine of the page calculates this')
        const at = q.get('at') ?? '', number = (key: string, other: number) => (q.has(key) ? Number(q.get(key)) : other), pitch = q.has('pitch') ? { pitch: Number(q.get('pitch')) } : {}
        if (verb === 'GET waveform') return send(200, await sound.waveform(project.id, project.data, at))
        return new Response(await sound.strike(project.id, project.data, { at, ...pitch, velocity: number('velocity', 0.8), seconds: number('seconds', 2) }) as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'audio/wav' } })
      }
      if (verb === 'POST midi') {
        const { edit, remarks } = await projects.importMidi(project, 'You', (q.get('name') || 'MIDI file').slice(0, 100), await body(req, 20e6), 
          { seconds: Math.max(0, Number(q.get('at')) || 0), ownTempo: q.get('own_tempo') === '1', ...(q.get('track') ? { track: q.get('track')! } : {}) })
        return send(200, { edit: edit.n, remarks })
      }
      if (verb === 'POST render') {
        const j = JSON.parse(String(await body(req, 1e4)) || '{}') as RenderOptions, second = (x: unknown) => (x === undefined ? undefined : Number(x))
        return send(200, await projects.render(project, { from: second(j.from), to: second(j.to), stems: j.stems === true, headphones: j.headphones === true }))
      }
      if (verb === 'POST voice') {
        if (!claude) return send(501, { error: 'this server has no key for Claude' })
        const asked = question.safeParse(JSON.parse(String(await body(req, 5e4))))
        if (!asked.success) throw new Mistake('this question was not understood')
        return send(200, await answerVoice(claude, project, sound, format, asked.data))
      }
      if (parts.length === 5 && uploads[parts[3]]) {
        const [folder, name] = parts.slice(3), { name: known, wrong } = uploads[folder]
        if (req.method === 'PUT' && !known.test(name)) throw new Mistake(wrong)
        return upload(req, q, project.id, fileName(folder, name), folder === 'baked' || folder === 'plugins')  // whose name tells what is inside, so it is the same
      }
    }
    return (req.method === 'GET' && (await page(path === '/' ? '/index.html' : path === '/car' ? '/car.html' : path))) || send(404, { error: 'there is nothing here' })
  }

  // GET lists the library, or gives one instrument. PUT brings a recording, and then POST the instrument that plays it.
  async function instruments(req: Request, q: URLSearchParams, [pack, name]: string[]): Promise<Response> {
    if (req.method === 'GET' && !pack) return send(200, await library.packs())
    if (req.method === 'GET' && name && !name.endsWith('.wav')) return send(200, await library.instrument(pack, name))
    if (req.method === 'POST' && pack && !name) {
      const j = JSON.parse(String(await body(req, 8e6))) as { name: string; licence?: string; url?: string; instrument: { id: string; name: string; source: Obj } }
      if (!j.instrument) throw new Mistake('"instrument" is missing')
      return send(201, await library.add({ id: pack, name: j.name, licence: j.licence, url: j.url }, j.instrument))
    }
    if (req.method === 'DELETE' && pack) { await library.remove(pack, name); return send(200, { ok: true }) }
    if (pack && name) return upload(req, q, shared, soundPath(pack, name), 'if it is as long')
    return send(404, { error: 'there is nothing here' })
  }

  // PUT sends a whole file, or a part of it with ?from=<bytes>&size=<bytes of the whole file>. GET tells how much has arrived.
  // `again` tells whether a file that is there already may be sent again, which changes nothing.
  async function upload(req: Request, q: URLSearchParams, id: string, path: string, again: boolean | 'if it is as long'): Promise<Response> {
    const found = await store.arrived(id, path)
    if (req.method === 'GET') return found ? send(200, { file: path, ...found }) : send(404, { error: 'there is no such file' })
    if (req.method !== 'PUT') return send(405, { error: 'use GET or PUT' })
    const parted = q.has('size'), from = parted ? Number(q.get('from') ?? 0) : 0, length = req.headers.has('content-length') ? Number(req.headers.get('content-length')) : undefined, size = parted ? Number(q.get('size')) : undefined
    if (found?.whole) {
      if (again === true || (again && found.size === (size ?? length))) return send(200, { file: path, ...found })
      throw new Mistake(`there is already a file called "${path.split('/').at(-1)}"`)
    }
    if (!Number.isSafeInteger(from) || from < 0 || (size !== undefined && (!Number.isSafeInteger(size) || size <= 0))) throw new Mistake('"from" and "size" are numbers of bytes')
    if ((size ?? length ?? Infinity) > 2e9) return send(413, { error: 'the file is too large' })
    if (from && from !== (found?.size ?? 0)) return send(409, { error: 'this part does not follow what has arrived', size: found?.size ?? 0 })
    const now = await store.write(id, path, req.body ?? new Blob([]).stream(), { from, length, size })
    return send(now.whole ? 201 : 202, { file: path, ...now })
  }

  // Sends a file, or the part that a player asks for when it jumps.
  async function file(req: Request, id: string, name: string): Promise<Response> {
    const asked = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? ''), range = asked && (asked[1] || asked[2]) ? asked : undefined
    let whole = 0
    const found = await store.read(id, name, size => {
      whole = size
      let from = 0, to = size - 1
      if (range) {
        if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])) } else from = Math.max(0, size - Number(range[2]))
        if (from > to) return
      }
      return { from, to }
    })
    if (found === 'nothing') return send(404, { error: 'there is no such file' })
    if (found === 'outside') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${whole}` } })
    const headers: Record<string, string> = { 'content-type': types[name.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream', 'accept-ranges': 'bytes',
      'content-length': String(found.to - found.from + 1), 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff' }
    if (range) headers['content-range'] = `bytes ${found.from}-${found.to}/${found.size}`
    return new Response(found.body, { status: range ? 206 : 200, headers })
  }

  return {
    url, projects, library, access,
    async fetch(req: Request): Promise<Response> {
      try { return await answer(req) }
      catch (e) {
        const status = e instanceof Mistake ? 400 : (e as { status?: number }).status ?? 500
        if (status === 500) console.error(e)
        return send(status, { error: status === 500 ? 'something went wrong in the server' : (e as Error).message })
      }
    },
    // The project that a page may open a live connection to, or the reason to refuse.
    async live(req: Request): Promise<Project | Response> {
      if (!known(req) || !req.headers.has('origin') || !ownPage(req) || !access.person(req)) return send(403, { error: 'log in first' })
      return projects.get(new URL(req.url).searchParams.get('project') ?? '').catch(() => send(404, { error: 'there is no such project' }))
    },
    // Whether this is the program that plays plugins, with its key. A page of another site can't pretend to be it.
    computer(req: Request): boolean { return known(req) && !req.headers.has('origin') && access.connector(req) !== undefined },
    close() { projects.close() },
  }
}
export type App = Awaited<ReturnType<typeof createApp>>
