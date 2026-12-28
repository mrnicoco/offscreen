// The Offscreen server on Cloudflare. The Studio, a Durable Object, answers everything and keeps the live connections.
import { DurableObject } from 'cloudflare:workers'
import readme from '../../engine/README.md'
import { type App, createApp } from '../src/app.ts'
import { Mistake } from '../src/address.ts'
import { bakesOf, carryOut, change, opening } from '../src/messages.ts'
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
  OFFSCREEN_STORAGE?: string  // bytes in R2. It is free up to 10 GB, and costs money beyond
}

export default {
  fetch(req, env) {
    if (new URL(req.url).pathname === '/health') return Response.json({ ok: true })
    if ((env.OFFSCREEN_PASSWORD ?? '').length < 12) return new Response('Offscreen needs a password of 12 characters or more before it opens. See "On Cloudflare" in server/README.md.', { status: 503 })
    return env.STUDIO.get(env.STUDIO.idFromName('studio')).fetch(req)
  },
} satisfies ExportedHandler<Env>

export class Studio extends DurableObject<Env> {
  #keep: Keep
  #app: Promise<App> | undefined
  #followed = new WeakSet<Project>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#keep = new Keep(ctx.storage, env.FILES, (id, edit) => {
      const text = JSON.stringify({ type: 'edit', edit })
      for (const socket of ctx.getWebSockets(id)) try { socket.send(text) } catch { /* it is closing */ }
    }, Number(env.OFFSCREEN_STORAGE ?? 9.5e9))
  }

  // Cloudflare only sends requests for the addresses of this Worker, so the address of the request is our own.
  #open(url: string): Promise<App> {
    if (!this.#app) {
      this.#app = createApp({
        url, password: this.env.OFFSCREEN_PASSWORD ?? '', store: this.#keep, sound: new Wasm(this.#keep, this.env.RENDERER), readme,
        page: async path => {
          const found = await this.env.PAGES.fetch(new URL(path, url))
          return found.ok ? new Response(found.body, found) : undefined
        },
      })
      this.#app.catch(() => { this.#app = undefined })
    }
    return this.#app
  }

  // Tells the pages of a project which plugin layers have their sound.
  #follow(project: Project): Project {
    if (this.#followed.has(project)) return project
    this.#followed.add(project)
    return project.on('bakes', bakes => { for (const socket of this.ctx.getWebSockets(project.id)) try { socket.send(JSON.stringify(bakesOf(bakes))) } catch { /* it is closing */ } })
  }

  async fetch(req: Request): Promise<Response> {
    const at = new URL(req.url), app = await this.#open(at.origin)
    if (at.pathname !== '/live') {
      const answer = await app.fetch(req)
      // Somebody who is logged in must read why a file is refused, and the connection breaks if its content is left unread.
      if ([400, 409].includes(answer.status) && req.body && !req.bodyUsed) await req.body.pipeTo(new WritableStream()).catch(() => {})
      return answer
    }
    if (req.headers.get('upgrade') !== 'websocket') return new Response('this address is for live connections', { status: 426 })
    const project = await app.live(req)
    if (project instanceof Response) return project
    const { 0: theirs, 1: ours } = new WebSocketPair()
    this.ctx.acceptWebSocket(ours, [project.id])  // stays open while this object sleeps
    ours.serializeAttachment({ project: project.id, url: at.origin })
    ours.send(JSON.stringify(opening(project, 'browser')))
    if (project.bakes?.length) ours.send(JSON.stringify(bakesOf(project.bakes)))
    this.ctx.waitUntil(this.#follow(project).recheck().catch(console.error))
    return new Response(null, { status: 101, webSocket: theirs })
  }

  async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    const say = (m: object) => socket.send(JSON.stringify(m)), { project, url } = socket.deserializeAttachment() as { project: string; url: string }
    let w
    try { w = change.parse(JSON.parse(String(data))) } catch { return say({ type: 'mistake', message: 'this message was not understood' }) }
    try { say({ type: 'done', ref: w.ref, edit: (await carryOut(this.#follow(await (await this.#open(url)).projects.get(project)), 'You', w)).n }) }
    catch (e) {
      if (!(e instanceof Mistake)) console.error(e)
      say({ type: 'mistake', ref: w.ref, message: e instanceof Mistake ? e.message : 'something went wrong in the server' })
    }
  }
}
