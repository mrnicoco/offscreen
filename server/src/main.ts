// The Offscreen server on a computer: projects in a folder, and the engine as a program.
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { type WebSocket, WebSocketServer } from 'ws'
import { createApp } from './app.ts'
import { Disk } from './disk.ts'
import { listen } from './live.ts'
import { Native } from './native.ts'
import { type Line, Plugins, silence } from './plugins.ts'
import type { ClaudeSetup } from './voice.ts'

export type Options = { engine: string; data: string; host: string; port: number; url?: string; password?: string; silence?: number; claude?: ClaudeSetup }

const here = import.meta.dirname, built = join(here, '../../ui/dist')
const pages = existsSync(join(built, 'index.html')) ? built : join(here, '../public')  // the interface, or a small page while it is not built
const isLocal = (host: string) => ['127.0.0.1', '::1', 'localhost'].includes(host)
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.woff2': 'font/woff2', '.json': 'application/json' }

async function page(path: string): Promise<Response | undefined> {
  const file = join(pages, normalize(decodeURIComponent(path))), type = types[extname(file)]
  const content = file.startsWith(pages) && type ? await readFile(file).catch(() => undefined) : undefined
  return content && new Response(content, { headers: { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' } })
}

function asked(req: IncomingMessage, url: string): Request {
  const headers = new Headers()
  let pieces: AsyncIterator<Buffer> | undefined
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1])
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : new ReadableStream({  // starts to read only when somebody wants the content
    async pull(c) {
      pieces ??= req[Symbol.asyncIterator]()
      const { value, done } = await pieces.next()
      if (done) c.close(); else c.enqueue(new Uint8Array(value))
    },
  }, { highWaterMark: 0 })
  return new Request(new URL(req.url ?? '/', url), { method: req.method, headers, body, duplex: 'half' } as RequestInit)
}
async function reply(res: ServerResponse, r: Response) {
  const headers: Record<string, string | string[]> = Object.fromEntries(r.headers)
  if (r.headers.has('set-cookie')) headers['set-cookie'] = r.headers.getSetCookie()
  res.writeHead(r.status, headers)
  if (!r.body) return void res.end()
  await pipeline(Readable.fromWeb(r.body as never), res).catch(e => { if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e })
}

export async function serve(o: Options) {
  if (o.password === undefined && !(isLocal(o.host) && (!o.url || isLocal(new URL(o.url).hostname)))) throw new Error('set OFFSCREEN_PASSWORD: without it, the server only runs for this computer')
  await mkdir(o.data, { recursive: true })
  const http = createServer()
  await new Promise<void>((done, fail) => http.once('error', fail).listen(o.port, o.host, done))
  const url = (o.url ?? `http://localhost:${(http.address() as AddressInfo).port}`).replace(/\/$/, '')
  const disk = new Disk(o.data), sound = new Native(o.engine, disk)
  const app = await createApp({ url, password: o.password, store: disk, sound, plugins: () => plugins, claude: o.claude, readme: await readFile(join(here, '../../engine/README.md'), 'utf8'), page })
    .catch(e => { http.close(); sound.close(); throw e })
  http.on('request', (req, res) => void app.fetch(asked(req, url)).then(r => reply(res, r)).then(() => { req.resume() }).catch(e => { console.error(e); res.destroy() }))

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 20e6 }), pages = new Map<Line, string>(), computers: WebSocket[] = [], pinged = new WeakMap<WebSocket, number>()
  const computer = () => computers.findLast(s => performance.now() - (pinged.get(s) ?? performance.now()) < (o.silence ?? silence))
  const plugins = new Plugins(app.projects, {
    computer,
    pages: id => [...pages].filter(([, p]) => id === undefined || p === id).map(([line]) => line),
  })
  function connected(s: WebSocket) {
    computers.push(s)
    s.on('message', (data: Buffer, isBinary) => {
      if (!isBinary && String(data) === 'ping') { pinged.set(s, performance.now()); return s.send('pong') }
      if (s === computer()) plugins.heard(isBinary ? new Uint8Array(data).buffer : String(data)).catch(console.error)
    })
    s.on('error', () => {})
    s.once('close', () => { const newest = s === computer(); computers.splice(computers.indexOf(s), 1); if (newest) plugins.gone() })
  }
  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {})
    const refuse = (why: string) => socket.end(`HTTP/1.1 ${why}\r\nConnection: close\r\n\r\n`)
    const { pathname } = new URL(req.url ?? '/', url)
    if (pathname === '/plugins') return app.computer(asked(req, url)) ? sockets.handleUpgrade(req, socket, head, connected) : refuse('401 Unauthorized')
    if (pathname !== '/live') return refuse('404 Not Found')
    app.live(asked(req, url)).then(p => p instanceof Response ? refuse(p.status === 403 ? '403 Forbidden' : '404 Not Found')
      : sockets.handleUpgrade(req, socket, head, s => void listen(s, p, sound.program, disk.folder(p.id), plugins, pages)), () => refuse('400 Bad Request'))
  })

  return {
    url, projects: app.projects,
    async close() { for (const s of sockets.clients) s.terminate(); http.closeAllConnections(); await new Promise(done => http.close(done)); app.close() },
  }
}

if (import.meta.main) {
  const env = process.env
  const server = await serve({
    engine: env.OFFSCREEN_ENGINE ?? join(here, '../../build/offscreen'), data: env.OFFSCREEN_DATA ?? join(here, '../../projects'),
    host: env.OFFSCREEN_HOST ?? '127.0.0.1', port: Number(env.PORT ?? 4300), url: env.OFFSCREEN_URL, password: env.OFFSCREEN_PASSWORD,
    claude: env.ANTHROPIC_API_KEY ? { key: env.ANTHROPIC_API_KEY } : undefined,
  }).catch(e => { console.error(`offscreen: ${e.message}`); process.exit(1) })
  console.log(`Offscreen is ready at ${server.url}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void server.close().then(() => process.exit(0)))
}
