// Lets in one person, with one password. Browsers get a cookie. Claude's connectors get tokens through OAuth 2.1:
// they register themselves, the person types the password on a page of this server, and the code is bound with PKCE.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { Store } from './store.ts'

type Client = { id: string; name: string; redirects: string[]; made: number }
type Grant = { client: string; until: number }
type Code = { client: string; redirect: string; challenge: string; until: number }
type State = { codes?: Record<string, Code>; clients: Client[]; sessions: Record<string, number>; access: Record<string, Grant>; refresh: Record<string, Grant> }

const hour = 3600e3, day = 24 * hour
const digest = (secret: string) => createHash('sha256').update(secret).digest('base64url')
const fresh = () => randomBytes(32).toString('base64url')
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
const slow = promisify(scrypt) as (password: string, salt: string, size: number) => Promise<Buffer>
const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

const claude = new Set(['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'])
const loopback = (u: URL) => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)

export async function body(req: Request, limit: number): Promise<Buffer> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of req.body ?? []) {
    if ((size += part.length) > limit) throw Object.assign(new Error('the request is too large'), { status: 413 })
    parts.push(part)
  }
  return Buffer.concat(parts)
}

export function send(status: number, content: string | object, headers: Record<string, string> = {}): Response {
  const page = typeof content === 'string'
  return new Response(page ? content : JSON.stringify(content), { status, headers: { 'content-type': page ? 'text/html; charset=utf-8' : 'application/json', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', ...headers } })
}

const door = (title: string, text: string, action: string, hidden: Record<string, string>, wrong: string) => `<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>:root{color-scheme:light}
body{font:17px/1.5 system-ui,sans-serif;max-width:24rem;margin:14vh auto;padding:0 1rem;background:#ffd400;color:#17171a}h1{font-size:1.7rem;line-height:1.2;margin:1.6rem 0 .5rem}svg{display:block;width:7rem}
input,button{font:inherit;width:100%;height:3rem;padding:0 1.2rem;margin:.4rem 0;box-sizing:border-box;border:0;border-radius:99px}input{background:#fff;color:inherit}button{background:#17171a;color:#fff;font-weight:600;cursor:pointer}:focus-visible{outline:3px solid #17171a;outline-offset:3px}</style>
<svg viewBox="1.6 6 88.4 79.7" aria-hidden="true"><path d="M40 6H90V60H60.5C60.5 47.83 51.63 37.73 40 35.82ZM57.5 60C57.5 71.87 47.87 81.5 36 81.5C24.13 81.5 14.5 71.87 14.5 60C14.5 48.13 24.13 38.5 36 38.5C42.34 38.5 48.04 41.25 51.98 45.61L42.14 52.75C40.49 51.35 38.34 50.5 36 50.5C30.75 50.5 26.5 54.75 26.5 60C26.5 65.25 30.75 69.5 36 69.5C41.25 69.5 45.5 65.25 45.5 60C45.5 58.72 45.25 57.51 44.79 56.39L54.62 49.25C56.45 52.41 57.5 56.08 57.5 60ZM15.21 42.67 13.1 45.59 7.03 41.18 9.15 38.27ZM49.86 36.76 53.27 30.08 50.06 28.44 46.65 35.13ZM58.9 45.59 64.97 41.18 62.85 38.27 56.79 42.67ZM53.82 80.36 56.36 77.82 61.67 83.12 59.12 85.67ZM37.8 33H34.2V25.5H37.8ZM25.35 35.13 22.14 36.76 18.73 30.08 21.94 28.44ZM15.64 77.82 18.18 80.36 12.88 85.67 10.33 83.12ZM62.95 57.55 70.36 56.38 69.79 52.83 62.39 54ZM61.12 70.06 62.23 66.63 69.37 68.95 68.26 72.37ZM9.61 54 9.05 57.55 1.64 56.38 2.21 52.83ZM9.77 66.63 10.88 70.06 3.74 72.37 2.63 68.95Z"/></svg>
<h1>${escape(title)}</h1><p>${escape(text)}</p><form method="post" action="${escape(action)}">${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`).join('')}
<label>Password<input type="password" name="password" autocomplete="current-password" autofocus required></label>${wrong ? `<p role="alert">${escape(wrong)}</p>` : ''}<button>Continue</button></form></html>`

export class Access {
  #url: string
  #store: Store
  #password: string | undefined
  #state: State = { clients: [], sessions: {}, access: {}, refresh: {} }
  #failures = 0
  #closedUntil = 0
  #writing: Promise<unknown> = Promise.resolve()

  // Without a password everybody who reaches the server is let in, so main.ts only allows that on this computer.
  constructor(url: string, store: Store, password: string | undefined) { this.#url = url; this.#store = store; this.#password = password }

  async load() {
    const kept = await this.#store.loadAccess()
    if (kept) this.#state = JSON.parse(kept)
    // A new password closes everything that the old one opened.
    if (this.#password === undefined) return
    const mark = (await slow(this.#password, 'offscreen', 32)).toString('base64url'), state = this.#state as State & { password?: string }
    if (state.password !== mark) this.#state = { clients: [], sessions: {}, access: {}, refresh: {}, password: mark } as State
    await this.#save()
  }

  // Who is asking, or undefined.
  person(req: Request): boolean {
    if (this.#password === undefined) return true
    const cookie = /(?:^|;\s*)offscreen=([\w-]+)/.exec(req.headers.get('cookie') ?? '')?.[1]
    return cookie !== undefined && (this.#state.sessions[digest(cookie)] ?? 0) > Date.now()
  }
  connector(req: Request): { token: string; clientId: string; scopes: string[]; expiresAt: number } | undefined {
    if (this.#password === undefined) return { token: 'local', clientId: 'local', scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600 }
    const token = /^Bearer ([\w-]+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]
    const grant = token && this.#state.access[digest(token)]
    return grant && grant.until > Date.now() ? { token, clientId: grant.client, scopes: [], expiresAt: Math.floor(grant.until / 1000) } : undefined
  }
  clientName(id: string): string { return this.#state.clients.find(c => c.id === id)?.name ?? 'Claude' }

  refuse(): Response {
    return send(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${this.#url}/.well-known/oauth-protected-resource/mcp"` })
  }
  loginPage(wrong = '', to = '/'): Response { return send(wrong ? 403 : 200, door('Offscreen', 'Log in to your studio.', '/login', to === '/' ? {} : { to }, wrong)) }

  // Answers the requests about access, or gives undefined for any other.
  async handle(req: Request, url: URL): Promise<Response | undefined> {
    const at = `${req.method} ${url.pathname}`
    if (at === 'GET /.well-known/oauth-protected-resource' || at === 'GET /.well-known/oauth-protected-resource/mcp')
      return send(200, { resource: `${this.#url}/mcp`, authorization_servers: [this.#url], bearer_methods_supported: ['header'] })
    if (at === 'GET /.well-known/oauth-authorization-server')
      return send(200, { issuer: this.#url, authorization_endpoint: `${this.#url}/oauth/authorize`, token_endpoint: `${this.#url}/oauth/token`, registration_endpoint: `${this.#url}/oauth/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true })
    if (at === 'POST /oauth/register') return this.#register(req)
    if (at === 'GET /oauth/authorize') return this.#ask(url.searchParams)
    if (at === 'POST /oauth/authorize') return this.#allow(req)
    if (at === 'POST /oauth/token') return this.#token(req)
    if (at === 'POST /login') return this.#login(req)
  }

  async #login(req: Request): Promise<Response> {
    const form = new URLSearchParams((await body(req, 1e4)).toString())
    const wrong = await this.#wrong(form.get('password') ?? '')
    const to = form.get('to') === '/car' ? '/car' : '/'
    if (wrong) return this.loginPage(wrong, to)
    const key = fresh()
    this.#state.sessions[digest(key)] = Date.now() + 90 * day
    await this.#save()
    return send(303, '', { location: to, 'set-cookie': `offscreen=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${90 * 86400}${this.#url.startsWith('https:') ? '; Secure' : ''}` })
  }

  // Guessing gets slower: from the fifth mistake on, everybody waits, up to a minute.
  async #wrong(password: string): Promise<string> {
    if (Date.now() < this.#closedUntil) return 'Too many wrong passwords. Wait a minute and try again.'
    if (this.#password !== undefined && same(password, this.#password)) { this.#failures = 0; return '' }
    if (++this.#failures >= 5) this.#closedUntil = Date.now() + Math.min(60e3, 1000 * 2 ** (this.#failures - 4))
    return 'This is not the password.'
  }

  async #register(req: Request): Promise<Response> {
    const no = (why: string) => send(400, { error: 'invalid_client_metadata', error_description: why })
    let j: { redirect_uris?: unknown; client_name?: unknown }
    try { j = JSON.parse((await body(req, 1e5)).toString()) } catch { return no('this is not JSON') }
    const redirects = j?.redirect_uris
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || !redirects.every(r => typeof r === 'string' && this.#mayReturn(r)))
      return send(400, { error: 'invalid_redirect_uri', error_description: 'only Claude and programs on your own computer can connect' })
    const client = { id: fresh(), name: (typeof j.client_name === 'string' ? j.client_name : 'Claude').slice(0, 60), redirects, made: Date.now() }
    const used = new Set([...Object.values(this.#state.refresh), ...Object.values(this.#state.access)].map(g => g.client))
    const waiting = this.#state.clients.filter(c => !used.has(c.id))
    const old = new Set(waiting.slice(0, Math.max(0, waiting.length - 50)))  // registering is open to all, so the list has a limit
    this.#state.clients = [...this.#state.clients.filter(c => !old.has(c)), client]
    await this.#save()
    return send(201, { client_id: client.id, client_name: client.name, redirect_uris: redirects, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })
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
  #ask(q: URLSearchParams, wrong = ''): Response {
    const r = this.#request(q)
    if (typeof r === 'string') return send(400, { error: 'invalid_request', error_description: r })
    const host = new URL(r.redirect).hostname, mine = host === 'localhost' || host.startsWith('127.') || host === '[::1]'
    const keep = Object.fromEntries(['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource'].flatMap(k => (q.has(k) ? [[k, q.get(k)!]] : [])))
    return send(wrong ? 403 : 200, door('Connect to Offscreen', `"${r.client.name}" wants to read and change your projects. It will return to ${mine ? 'a program on this computer. Only continue if you have just started it yourself' : host}.`, '/oauth/authorize', keep, wrong))
  }
  async #allow(req: Request): Promise<Response> {
    const form = new URLSearchParams((await body(req, 1e5)).toString()), r = this.#request(form)
    if (typeof r === 'string') return send(400, { error: 'invalid_request', error_description: r })
    const wrong = await this.#wrong(form.get('password') ?? '')
    if (wrong) return this.#ask(form, wrong)
    const code = fresh(), back = new URL(r.redirect)
    const codes = (this.#state.codes ??= {})
    codes[digest(code)] = { client: r.client.id, redirect: r.redirect, challenge: form.get('code_challenge')!, until: Date.now() + 60e3 }
    await this.#save()
    back.searchParams.set('code', code)
    if (form.has('state')) back.searchParams.set('state', form.get('state')!)
    back.searchParams.set('iss', this.#url)
    return send(303, '', { location: back.href })
  }

  async #token(req: Request): Promise<Response> {
    const form = new URLSearchParams((await body(req, 1e5)).toString()), client = form.get('client_id') ?? ''
    const no = (error: string) => send(400, { error })
    if (form.get('grant_type') === 'authorization_code') {
      const key = digest(form.get('code') ?? ''), code = this.#state.codes?.[key]
      if (code) delete this.#state.codes![key]  // a code works once, right or wrong
      if (code) await this.#save()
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
    return send(200, { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh })
  }

  #save(): Promise<unknown> {
    const now = Date.now(), s = this.#state
    for (const [k, until] of Object.entries(s.sessions)) if (until < now) delete s.sessions[k]
    for (const list of [s.access, s.refresh, s.codes ?? {}]) for (const [k, g] of Object.entries(list)) if (g.until < now) delete list[k]
    const text = JSON.stringify(s)
    return (this.#writing = this.#writing.catch(() => {}).then(() => this.#store.saveAccess(text)))
  }
}
