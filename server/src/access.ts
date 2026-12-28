// Lets in one person, with one password. Browsers get a cookie. Claude's connectors get tokens through OAuth 2.1:
// they register themselves, the person types the password on a page of this server, and the code is bound with PKCE.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { chmod, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'

type Client = { id: string; name: string; redirects: string[]; made: number }
type Grant = { client: string; until: number }
type State = { clients: Client[]; sessions: Record<string, number>; access: Record<string, Grant>; refresh: Record<string, Grant> }

const hour = 3600e3, day = 24 * hour
const digest = (secret: string) => createHash('sha256').update(secret).digest('base64url')
const fresh = () => randomBytes(32).toString('base64url')
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
const slow = promisify(scrypt) as (password: string, salt: string, size: number) => Promise<Buffer>
const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

const claude = new Set(['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'])
const loopback = (u: URL) => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)

export async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    if ((size += part.length) > limit) throw Object.assign(new Error('the request is too large'), { status: 413 })
    parts.push(part)
  }
  return Buffer.concat(parts)
}

export function send(res: ServerResponse, status: number, content: string | object, headers: Record<string, string> = {}) {
  const page = typeof content === 'string'
  res.writeHead(status, { 'content-type': page ? 'text/html; charset=utf-8' : 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', ...headers })
  res.end(page ? content : JSON.stringify(content))
}

const door = (title: string, text: string, action: string, hidden: Record<string, string>, wrong: string) => `<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>:root{color-scheme:light dark}
body{font:17px/1.5 system-ui,sans-serif;max-width:24rem;margin:18vh auto;padding:0 1rem}h1{font-size:1.6rem;font-weight:500}input,button{font:inherit;width:100%;padding:.6rem;margin:.4rem 0;box-sizing:border-box}</style>
<h1>${escape(title)}</h1><p>${escape(text)}</p><form method="post" action="${escape(action)}">${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`).join('')}
<label>Password<input type="password" name="password" autocomplete="current-password" autofocus required></label>${wrong ? `<p role="alert">${escape(wrong)}</p>` : ''}<button>Continue</button></form></html>`

export class Access {
  #url: string
  #file: string
  #password: string | undefined
  #state: State = { clients: [], sessions: {}, access: {}, refresh: {} }
  #codes = new Map<string, { client: string; redirect: string; challenge: string; until: number }>()
  #failures = 0
  #closedUntil = 0
  #writing: Promise<unknown> = Promise.resolve()

  // Without a password everybody who reaches the server is let in, so main.ts only allows that on this computer.
  constructor(url: string, file: string, password: string | undefined) { this.#url = url; this.#file = file; this.#password = password }

  async load() {
    try { this.#state = JSON.parse(await readFile(this.#file, 'utf8')) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    // A new password closes everything that the old one opened.
    if (this.#password === undefined) return
    const mark = (await slow(this.#password, 'offscreen', 32)).toString('base64url'), state = this.#state as State & { password?: string }
    if (state.password !== mark) this.#state = { clients: [], sessions: {}, access: {}, refresh: {}, password: mark } as State
    await this.#save()
  }

  // Who is asking, or undefined.
  person(req: IncomingMessage): boolean {
    if (this.#password === undefined) return true
    const cookie = /(?:^|;\s*)offscreen=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]
    return cookie !== undefined && (this.#state.sessions[digest(cookie)] ?? 0) > Date.now()
  }
  connector(req: IncomingMessage): { token: string; clientId: string; scopes: string[]; expiresAt: number } | undefined {
    if (this.#password === undefined) return { token: 'local', clientId: 'local', scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600 }
    const token = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? '')?.[1]
    const grant = token && this.#state.access[digest(token)]
    return grant && grant.until > Date.now() ? { token, clientId: grant.client, scopes: [], expiresAt: Math.floor(grant.until / 1000) } : undefined
  }
  clientName(id: string): string { return this.#state.clients.find(c => c.id === id)?.name ?? 'Claude' }

  refuse(res: ServerResponse) {
    send(res, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${this.#url}/.well-known/oauth-protected-resource/mcp"` })
  }
  loginPage(res: ServerResponse, wrong = '') { send(res, wrong ? 403 : 200, door('Offscreen', 'Log in to your studio.', '/login', {}, wrong)) }

  // Answers the requests about access, and tells whether it did.
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const at = `${req.method} ${url.pathname}`
    if (at === 'GET /.well-known/oauth-protected-resource' || at === 'GET /.well-known/oauth-protected-resource/mcp')
      send(res, 200, { resource: `${this.#url}/mcp`, authorization_servers: [this.#url], bearer_methods_supported: ['header'] })
    else if (at === 'GET /.well-known/oauth-authorization-server')
      send(res, 200, { issuer: this.#url, authorization_endpoint: `${this.#url}/oauth/authorize`, token_endpoint: `${this.#url}/oauth/token`, registration_endpoint: `${this.#url}/oauth/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true })
    else if (at === 'POST /oauth/register') await this.#register(req, res)
    else if (at === 'GET /oauth/authorize') this.#ask(res, url.searchParams)
    else if (at === 'POST /oauth/authorize') await this.#allow(req, res)
    else if (at === 'POST /oauth/token') await this.#token(req, res)
    else if (at === 'POST /login') await this.#login(req, res)
    else return false
    return true
  }

  async #login(req: IncomingMessage, res: ServerResponse) {
    const form = new URLSearchParams((await body(req, 1e4)).toString())
    const wrong = await this.#wrong(form.get('password') ?? '')
    if (wrong) return this.loginPage(res, wrong)
    const key = fresh()
    this.#state.sessions[digest(key)] = Date.now() + 90 * day
    await this.#save()
    send(res, 303, '', { location: '/', 'set-cookie': `offscreen=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${90 * 86400}${this.#url.startsWith('https:') ? '; Secure' : ''}` })
  }

  // Guessing gets slower: from the fifth mistake on, everybody waits, up to a minute.
  async #wrong(password: string): Promise<string> {
    if (Date.now() < this.#closedUntil) return 'Too many wrong passwords. Wait a minute and try again.'
    if (this.#password !== undefined && same(password, this.#password)) { this.#failures = 0; return '' }
    if (++this.#failures >= 5) this.#closedUntil = Date.now() + Math.min(60e3, 1000 * 2 ** (this.#failures - 4))
    return 'This is not the password.'
  }

  async #register(req: IncomingMessage, res: ServerResponse) {
    const no = (why: string) => send(res, 400, { error: 'invalid_client_metadata', error_description: why })
    let j: { redirect_uris?: unknown; client_name?: unknown }
    try { j = JSON.parse((await body(req, 1e5)).toString()) } catch { return no('this is not JSON') }
    const redirects = j?.redirect_uris
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || !redirects.every(r => typeof r === 'string' && this.#mayReturn(r)))
      return send(res, 400, { error: 'invalid_redirect_uri', error_description: 'only Claude and programs on your own computer can connect' })
    const client = { id: fresh(), name: (typeof j.client_name === 'string' ? j.client_name : 'Claude').slice(0, 60), redirects, made: Date.now() }
    const used = new Set([...Object.values(this.#state.refresh), ...Object.values(this.#state.access)].map(g => g.client))
    const waiting = this.#state.clients.filter(c => !used.has(c.id))
    const old = new Set(waiting.slice(0, Math.max(0, waiting.length - 50)))  // registering is open to all, so the list has a limit
    this.#state.clients = [...this.#state.clients.filter(c => !old.has(c)), client]
    await this.#save()
    send(res, 201, { client_id: client.id, client_name: client.name, redirect_uris: redirects, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })
  }
  #mayReturn(uri: string): boolean { try { return claude.has(uri) || loopback(new URL(uri)) } catch { return false } }

  // A program on the person's computer may use another port than the one that it registered.
  #matches(client: Client, uri: string): boolean {
    if (client.redirects.includes(uri)) return true
    const plain = (s: string) => { const u = new URL(s); u.port = ''; return u.href }
    try { return loopback(new URL(uri)) && client.redirects.some(r => loopback(new URL(r)) && plain(r) === plain(uri)) } catch { return false }
  }
  #request(q: URLSearchParams): { client: Client; redirect: string } | string {
    const client = this.#state.clients.find(c => c.id === q.get('client_id')), redirect = q.get('redirect_uri') ?? ''
    if (!client) return 'This program is not registered. Connect it again from Claude.'
    if (!this.#matches(client, redirect)) return 'The return address does not belong to this program.'
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(q.get('code_challenge') ?? '')) return 'The request is incomplete.'
    if (q.has('resource') && q.get('resource')!.replace(/\/$/, '') !== `${this.#url}/mcp`) return 'The request is for another server.'
    return { client, redirect }
  }
  #ask(res: ServerResponse, q: URLSearchParams, wrong = '') {
    const r = this.#request(q)
    if (typeof r === 'string') return send(res, 400, { error: 'invalid_request', error_description: r })
    const host = new URL(r.redirect).hostname, mine = host === 'localhost' || host.startsWith('127.') || host === '[::1]'
    const keep = Object.fromEntries(['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource'].flatMap(k => (q.has(k) ? [[k, q.get(k)!]] : [])))
    send(res, wrong ? 403 : 200, door('Connect to Offscreen', `"${r.client.name}" wants to read and change your projects. It will return to ${mine ? 'a program on this computer. Only continue if you have just started it yourself' : host}.`, '/oauth/authorize', keep, wrong))
  }
  async #allow(req: IncomingMessage, res: ServerResponse) {
    const form = new URLSearchParams((await body(req, 1e5)).toString()), r = this.#request(form)
    if (typeof r === 'string') return send(res, 400, { error: 'invalid_request', error_description: r })
    const wrong = await this.#wrong(form.get('password') ?? '')
    if (wrong) return this.#ask(res, form, wrong)
    const code = fresh(), back = new URL(r.redirect)
    for (const [c, x] of this.#codes) if (x.until < Date.now()) this.#codes.delete(c)
    this.#codes.set(digest(code), { client: r.client.id, redirect: r.redirect, challenge: form.get('code_challenge')!, until: Date.now() + 60e3 })
    back.searchParams.set('code', code)
    if (form.has('state')) back.searchParams.set('state', form.get('state')!)
    back.searchParams.set('iss', this.#url)
    send(res, 303, '', { location: back.href })
  }

  async #token(req: IncomingMessage, res: ServerResponse) {
    const form = new URLSearchParams((await body(req, 1e5)).toString()), client = form.get('client_id') ?? ''
    const no = (error: string) => send(res, 400, { error })
    if (form.get('grant_type') === 'authorization_code') {
      const key = digest(form.get('code') ?? ''), code = this.#codes.get(key)
      this.#codes.delete(key)  // a code works once, right or wrong
      if (!code || code.until < Date.now() || code.client !== client || code.redirect !== form.get('redirect_uri') || digest(form.get('code_verifier') ?? '') !== code.challenge) return no('invalid_grant')
    } else if (form.get('grant_type') === 'refresh_token') {
      const key = digest(form.get('refresh_token') ?? ''), grant = this.#state.refresh[key]
      if (!grant || grant.until < Date.now() || grant.client !== client) return no('invalid_grant')
      delete this.#state.refresh[key]
    } else return no('unsupported_grant_type')
    const access = fresh(), refresh = fresh()
    this.#state.access[digest(access)] = { client, until: Date.now() + hour }
    this.#state.refresh[digest(refresh)] = { client, until: Date.now() + 60 * day }
    await this.#save()
    send(res, 200, { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh })
  }

  #save(): Promise<unknown> {
    const now = Date.now(), s = this.#state
    for (const [k, until] of Object.entries(s.sessions)) if (until < now) delete s.sessions[k]
    for (const list of [s.access, s.refresh]) for (const [k, g] of Object.entries(list)) if (g.until < now) delete list[k]
    const text = JSON.stringify(s)
    return (this.#writing = this.#writing.catch(() => {}).then(async () => {
      await writeFile(`${this.#file}.new`, text, { mode: 0o600 })
      await chmod(`${this.#file}.new`, 0o600)
      await rename(`${this.#file}.new`, this.#file)
    }))
  }
}
