// The Offscreen server on Cloudflare. The Studio, a Durable Object, answers everything and keeps the live connections.
import { DurableObject } from 'cloudflare:workers'
import readme from '../../engine/README.md'
import { type App, createApp } from '../src/app.ts'
import { Mistake } from '../src/address.ts'
import * as z from 'zod'
import { bakesOf, carryOut, changes, opening } from '../src/messages.ts'
import { isWish, Plugins, silence, wishes } from '../src/plugins.ts'
import type { Project } from '../src/projects.ts'
import { Keep } from './keep.ts'
import type { Renderer } from './renderer.ts'
import { Wasm } from './wasm.ts'
export { Renderer } from './renderer.ts'

export type Env = {
  STUDIO: DurableObjectNamespace<Studio>
  RENDERER: DurableObjectNamespace<Renderer>
  FILES: R2Bucket
  PAGES: Fetcher
  OFFSCREEN_PASSWORD?: string
  ANTHROPIC_API_KEY?: string  // to understand free speech in the car. Without it, the car page knows its fixed commands
  OFFSCREEN_STORAGE?: string  // bytes in R2. It is free up to 10 GB, and costs money beyond
}

// The studio lets somebody in, and says here which file of the interface to send. The Worker around it sends the file, because
// the studio goes on with the files from before when a deployment changes only those.
const shows = 'x-offscreen-shows'

export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname === '/health') return Response.json({ ok: true })
    if ((env.OFFSCREEN_PASSWORD ?? '').length < 12) return new Response('Offscreen needs a password of 12 characters or more before it opens. See "On Cloudflare" in server/README.md.', { status: 503 })
    const answer = await env.STUDIO.get(env.STUDIO.idFromName('studio')).fetch(req), path = answer.headers.get(shows)
    if (!path) return answer
    const found = await env.PAGES.fetch(new URL(path, req.url))
    if (!found.ok) return Response.json({ error: 'there is nothing here' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    const headers = new Headers(found.headers)
    for (const [name, value] of [['x-content-type-options', 'nosniff'], ['x-frame-options', 'DENY'], ['referrer-policy', 'same-origin']]) headers.set(name, value)
    return new Response(found.body, { status: found.status, headers })
  },
} satisfies ExportedHandler<Env>

const wish = z.discriminatedUnion('do', [...changes, ...wishes])
const computers = 'pc:'  // marks the connections of the plugin program. No project can have this name

export class Studio extends DurableObject<Env> {
  #keep: Keep
  #app: Promise<App> | undefined
  #plugins: Plugins | undefined
  #followed = new WeakSet<Project>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))  // answers without waking this object
    this.#keep = new Keep(ctx.storage, env.FILES, (id, edit) => {
      const text = JSON.stringify({ type: 'edit', edit })
      for (const socket of ctx.getWebSockets(id)) try { socket.send(text) } catch { /* it is closing */ }
    }, Number(env.OFFSCREEN_STORAGE ?? 9.5e9))
  }

  // Cloudflare only sends requests for the addresses of this Worker, so the address of the request is our own.
  #open(url: string): Promise<App> {
    if (!this.#app) {
      this.#app = createApp({
        url, password: this.env.OFFSCREEN_PASSWORD ?? '', store: this.#keep, plugins: () => this.#plugins, claude: this.env.ANTHROPIC_API_KEY ? { key: this.env.ANTHROPIC_API_KEY } : undefined, sound: new Wasm(this.#keep, this.env.RENDERER), readme,
        page: async path => new Response(null, { headers: { [shows]: path } }),
      }).then(app => {
        this.#plugins = new Plugins(app.projects, { computer: () => this.#computer(), pages: id => this.ctx.getWebSockets(id).filter(s => !this.#isComputer(s)) })
        return app
      })
      this.#app.catch(() => { this.#app = undefined })
    }
    return this.#app
  }

  #isComputer(socket: WebSocket) { return this.ctx.getTags(socket).includes(computers) }
  #computer(): WebSocket | undefined {  // the one that connected last
    const since = (s: WebSocket) => (s.deserializeAttachment() as { since: number }).since
    const awake = (s: WebSocket) => {  // an older program never sends a "ping"
      const last = this.ctx.getWebSocketAutoResponseTimestamp(s)
      return !last || Date.now() - last.getTime() < silence
    }
    return this.ctx.getWebSockets(computers).filter(s => s.readyState === WebSocket.OPEN && awake(s)).sort((a, b) => since(b) - since(a))[0]
  }

  // Tells the pages of a project which plugin layers have their sound.
  #follow(project: Project): Project {
    if (this.#followed.has(project)) return project
    this.#followed.add(project)
    return project.on('bakes', bakes => { for (const socket of this.ctx.getWebSockets(project.id)) try { socket.send(JSON.stringify(bakesOf(bakes))) } catch { /* it is closing */ } })
  }

  async fetch(req: Request): Promise<Response> {
    const at = new URL(req.url), app = await this.#open(at.origin)
    if (at.pathname !== '/live' && at.pathname !== '/plugins') {
      const answer = await app.fetch(req)
      // Somebody who is logged in must read why a file is refused, and the connection breaks if its content is left unread.
      if ([400, 409].includes(answer.status) && req.body && !req.bodyUsed) await req.body.pipeTo(new WritableStream()).catch(() => {})
      return answer
    }
    if (req.headers.get('upgrade') !== 'websocket') return new Response('this address is for live connections', { status: 426 })
    if (at.pathname === '/plugins') {
      if (!app.computer(req)) return new Response('log in first', { status: 401 })
      const { 0: theirs, 1: ours } = new WebSocketPair()
      this.ctx.acceptWebSocket(ours, [computers])
      ours.serializeAttachment({ since: Date.now(), url: at.origin })
      return new Response(null, { status: 101, webSocket: theirs })
    }
    const project = await app.live(req)
    if (project instanceof Response) return project
    const { 0: theirs, 1: ours } = new WebSocketPair()
    this.ctx.acceptWebSocket(ours, [project.id])  // stays open while this object sleeps
    ours.serializeAttachment({ project: project.id, url: at.origin })
    ours.send(JSON.stringify(opening(project, 'browser')))
    if (project.bakes?.length) ours.send(JSON.stringify(bakesOf(project.bakes)))
    this.#plugins!.greet(ours)
    this.ctx.waitUntil(this.#follow(project).recheck().catch(console.error))
    return new Response(null, { status: 101, webSocket: theirs })
  }

  async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (this.#isComputer(socket)) {
      await this.#open((socket.deserializeAttachment() as { url: string }).url)
      if (socket === this.#computer()) await this.#plugins!.heard(data).catch(console.error)
      return
    }
    const say = (m: object) => socket.send(JSON.stringify(m)), { project, url } = socket.deserializeAttachment() as { project: string; url: string }
    let w
    try { w = wish.parse(JSON.parse(String(data))) } catch { return say({ type: 'mistake', message: 'this message was not understood' }) }
    try {
      const p = this.#follow(await (await this.#open(url)).projects.get(project))
      if (isWish(w)) { await this.#plugins!.asked(p, w, socket); if (w.do !== 'hand') say({ type: 'done', ref: w.ref }) }
      else say({ type: 'done', ref: w.ref, edit: (await carryOut(p, 'You', w)).n })
    }
    catch (e) {
      if (!(e instanceof Mistake)) console.error(e)
      say({ type: 'mistake', ref: w.ref, message: e instanceof Mistake ? e.message : 'something went wrong in the server' })
    }
  }

  async webSocketClose(socket: WebSocket) {
    if (!this.#isComputer(socket)) return
    const { url, since } = socket.deserializeAttachment() as { url: string; since: number }, now = this.#computer()
    if (now && (now.deserializeAttachment() as { since: number }).since > since) return  // it has connected again meanwhile
    await this.#open(url)
    this.#plugins!.gone()
  }
  webSocketError(socket: WebSocket) { return this.webSocketClose(socket) }
}
