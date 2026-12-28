// The Offscreen server: keeps the projects, runs the engine, and answers the browser and Claude.
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { WebSocketServer } from 'ws'
import { Access, body, send } from './access.ts'
import { Mistake, type Obj } from './address.ts'
import { command } from './engine.ts'
import { listen } from './live.ts'
import { Projects } from './projects.ts'
import { readFormat, studio } from './tools.ts'

export type Options = { engine: string; data: string; host: string; port: number; url?: string; password?: string }

const here = import.meta.dirname
const isLocal = (host: string) => ['127.0.0.1', '::1', 'localhost'].includes(host)

export async function serve(o: Options) {
  if (o.password !== undefined && o.password.length < 12) throw new Error('OFFSCREEN_PASSWORD needs 12 characters or more')
  if (o.password === undefined && !(isLocal(o.host) && (!o.url || isLocal(new URL(o.url).hostname)))) throw new Error('set OFFSCREEN_PASSWORD: without it, the server only runs for this computer')
  await mkdir(o.data, { recursive: true })
  const projects = new Projects(resolve(o.data), resolve(o.engine))
  const format = await readFormat(join(here, '../../engine/README.md'))
  const catalogue = JSON.parse(await command(projects.program, ['catalogue'])) as Obj

  const http = createServer((req, res) => void answer(req, res).catch(e => {
    if (res.headersSent) return res.destroy()
    const status = e instanceof Mistake ? 400 : (e as { status?: number }).status ?? 500
    if (status === 500) console.error(e)
    send(res, status, { error: status === 500 ? 'something went wrong in the server' : (e as Error).message })
  }))
  await new Promise<void>((done, fail) => http.once('error', fail).listen(o.port, o.host, done))
  const url = (o.url ?? `http://localhost:${(http.address() as AddressInfo).port}`).replace(/\/$/, ''), own = new URL(url)
  const access = new Access(url, join(resolve(o.data), '.access.json'), o.password)
  await access.load()

  const mcp = toNodeHandler(createMcpHandler(({ authInfo }) => studio(projects, access.clientName(authInfo?.clientId ?? ''), url, format)))
  // Refuses other sites that point their name at this server, and pages of other sites that call it.
  const known = (req: IncomingMessage) => req.headers.host === own.host || (o.password === undefined && isLocal(new URL(`http://${req.headers.host}`).hostname))
  const ownPage = (req: IncomingMessage) => req.headers.origin === undefined || req.headers.origin === own.origin || (o.password === undefined && isLocal(new URL(req.headers.origin).hostname))

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const at = new URL(req.url ?? '/', url), path = at.pathname
    if (path === '/health') return send(res, 200, { ok: true })
    if (!known(req)) return send(res, 403, { error: 'unknown host' })
    if (path.startsWith('/oauth/') || path.startsWith('/.well-known/') || (path === '/login' && ownPage(req)))
      if (o.password !== undefined && (await access.handle(req, res, at))) return
    if (path === '/mcp') {
      const auth = access.connector(req)
      if (!auth) return access.refuse(res)
      if (o.password === undefined && !ownPage(req)) return send(res, 403, { error: 'unknown origin' })
      return mcp(Object.assign(req, { auth }), res)
    }
    if (!access.person(req)) return path === '/' ? access.loginPage(res) : send(res, 401, { error: 'log in first' })
    if (req.method !== 'GET' && !ownPage(req)) return send(res, 403, { error: 'unknown origin' })
    if (path === '/' && req.method === 'GET') return send(res, 200, await readFile(join(here, '../public/index.html'), 'utf8'))

    const parts = path.split('/').slice(1).map(p => { try { return decodeURIComponent(p) } catch { throw new Mistake('this address is not valid') } })
    const what = `${req.method} ${parts.slice(0, 2).join('/')}`
    if (path === '/api/catalogue') return send(res, 200, catalogue)
    if (what === 'GET api/projects' && parts.length === 2) return send(res, 200, await projects.list())
    if (what === 'POST api/projects' && parts.length === 2) {
      const j = JSON.parse(String(await body(req, 50e6))) as { id: string; project: Obj }
      return send(res, 201, { id: (await projects.create(String(j.id), j.project)).id })
    }
    if (parts[0] === 'files' && req.method === 'GET') {
      const project = await projects.get(parts[1]), names = parts.slice(2)
      if (!names.length || names.length > 2) throw new Mistake('there is no such file')
      names.forEach(n => project.file(n))
      return file(req, res, join(project.folder, 'renders', ...names), 'audio/wav')
    }
    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const project = await projects.get(parts[2]), verb = `${req.method} ${parts[3] ?? ''}`
      if (verb === 'GET ') return send(res, 200, { id: project.id, project: project.data, edits: project.edits.slice(-200).map(({ back, ops, ...e }) => e) })
      if (verb === 'GET midi') {
        const midi = await projects.exportMidi(project)
        res.writeHead(200, { 'content-type': 'audio/midi', 'content-disposition': `attachment; filename="${project.id}.mid"` })
        return void res.end(midi)
      }
      if (verb === 'POST midi') {
        const q = at.searchParams
        const { edit, remarks } = await projects.importMidi(project, 'You', (q.get('name') || 'MIDI file').slice(0, 100), await body(req, 20e6), Math.max(0, Number(q.get('at')) || 0), q.get('own_tempo') === '1')
        return send(res, 200, { edit: edit.n, remarks })
      }
      if (verb === 'POST render') {
        const j = JSON.parse(String(await body(req, 1e4)) || '{}') as { from?: number; to?: number; stems?: boolean }
        const { file, stems } = await projects.render(project, { from: j.from === undefined ? undefined : Number(j.from), to: j.to === undefined ? undefined : Number(j.to), stems: j.stems === true })
        return send(res, 200, { file: `/files/${project.id}/${file}`, stems: stems.map(s => `/files/${project.id}/${s.split('/').map(encodeURIComponent).join('/')}`) })
      }
      if (verb === 'PUT recordings' && parts[4]) {  // the project then names it "recordings/<name>"
        const to = join(project.folder, 'recordings', parts[4])
        if (!/\.wav$/i.test(project.file(parts[4]))) throw new Mistake('the engine only reads WAV files')
        if (await stat(to).catch(() => undefined)) throw new Mistake(`there is already a recording called "${parts[4]}"`)
        if (Number(req.headers['content-length'] ?? Infinity) > 2e9) throw Object.assign(new Error('the recording is too large'), { status: 413 })
        await mkdir(join(project.folder, 'recordings'), { recursive: true })
        const draft = `${to}.${process.pid}-${Date.now()}.new`
        try { await pipeline(req, createWriteStream(draft)); await rename(draft, to) } catch (e) { await rm(draft, { force: true }); throw e }
        return send(res, 201, { file: `recordings/${parts[4]}` })
      }
    }
    send(res, 404, { error: 'there is nothing here' })
  }

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 20e6 })
  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    const refuse = (why: string) => socket.end(`HTTP/1.1 ${why}\r\nConnection: close\r\n\r\n`)
    try {
      const at = new URL(req.url ?? '/', url)
      if (at.pathname !== '/live') return refuse('404 Not Found')
      if (!known(req) || !req.headers.origin || !ownPage(req) || !access.person(req)) return refuse('403 Forbidden')
      projects.get(at.searchParams.get('project') ?? '').then(p => sockets.handleUpgrade(req, socket, head, s => void listen(s, p, projects.program)), () => refuse('404 Not Found'))
    } catch { refuse('400 Bad Request') }
  })

  return {
    url, projects,
    async close() { for (const s of sockets.clients) s.terminate(); http.closeAllConnections(); await new Promise(done => http.close(done)); projects.close() },
  }
}

// Sends a file, or the part that a player asks for when it jumps.
async function file(req: IncomingMessage, res: ServerResponse, path: string, type: string) {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) return send(res, 404, { error: 'there is no such file' })
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  let from = 0, to = info.size - 1
  if (range && (range[1] || range[2])) {
    if (range[1]) { from = Number(range[1]); if (range[2]) to = Math.min(to, Number(range[2])) } else from = Math.max(0, info.size - Number(range[2]))
    if (from > to) return void res.writeHead(416, { 'content-range': `bytes */${info.size}` }).end()
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': to - from + 1, 'content-range': `bytes ${from}-${to}/${info.size}` })
  } else res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': info.size })
  await pipeline(createReadStream(path, { start: from, end: to }), res).catch(e => { if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e })
}

if (import.meta.main) {
  const env = process.env
  const server = await serve({
    engine: env.OFFSCREEN_ENGINE ?? join(here, '../../build/offscreen'), data: env.OFFSCREEN_DATA ?? join(here, '../../projects'),
    host: env.OFFSCREEN_HOST ?? '127.0.0.1', port: Number(env.PORT ?? 4300), url: env.OFFSCREEN_URL, password: env.OFFSCREEN_PASSWORD,
  }).catch(e => { console.error(`offscreen: ${e.message}`); process.exit(1) })
  console.log(`Offscreen is ready at ${server.url}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.close().then(() => process.exit(0)))
}
