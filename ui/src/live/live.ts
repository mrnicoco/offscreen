// Playing the plugins of the studio PC at once. The keys go there over a direct line, and the sound comes back the same way,
// so neither passes through the server. That one only carries the offer and the answer that open the line.
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'
import { baseOf, type Layer, type Project } from '../core/types.ts'
import type { Key, News, Wire } from './wire.ts'
import { wire } from './wire.ts'
import type { Order } from './worker.ts'

type Live = {
  path: string | null            // the source that is played, such as "strings/source"
  is: 'off' | 'opening' | 'on'
  delay: number | null           // milliseconds from a key to its sound, as far as this page can tell
}
export const live = new Store<Live>({ path: null, is: 'off', delay: null })

type Session = { line: string; end(): void; answer(sdp: string): void; wire?: Wire; since: number; volume(): void }
let session: Session | undefined

export const plays = (path: string) => live.state.is === 'on' && live.state.path === path
export function playLive(...key: Key) { session?.wire?.play(key) }
/** While somebody records, the PC doesn't use a pause to calculate something else. */
export function stayLive(on: boolean) { session?.wire?.stay(on) }

export function endLive(why?: string) {
  const s = session
  if (!s) return
  session = undefined
  s.end()
  live.set({ path: null, is: 'off', delay: null })
  if (why) studio.tell(why)
}

const noWay = 'No direct line to the studio PC. This computer and the PC have to be in the same network, and the firewall of Windows has to allow Offscreen Plugins there.'
async function refused(): Promise<boolean> {  // some browsers ask before a page may reach other computers at home
  try { return (await navigator.permissions.query({ name: 'local-network' as PermissionName })).state === 'denied' } catch { return false }
}

/** How loud the layer is in the mix, without what moves. */
export function levelOf(project: Project | null, path: string): number {
  let list: Layer[] | undefined = project?.tracks, db = 0
  for (const id of path.replace(/\/source$/, '').split('/')) { const l: Layer | undefined = list?.find(x => x.id === id); db += baseOf(l?.level_db); list = l?.children }
  return 10 ** (Math.min(12, db) / 20)
}

export async function goLive(path: string, retry = false): Promise<void> {
  endLive()
  const line = crypto.randomUUID(), context = new AudioContext({ sampleRate: 48000, latencyHint: 0 }), peer = new RTCPeerConnection()
  void context.resume()
  const { port1: speaker, port2: hears } = new MessageChannel(), gain = new GainNode(context, { gain: levelOf(studio.state.project, path) })
  let worker: Worker | undefined, there = 0, holds = 0, plugin = 0, timer: ReturnType<typeof setTimeout> | undefined
  const mine = () => session?.line === line
  const s: Session = session = {
    line, since: performance.now(),
    answer: sdp => void peer.setRemoteDescription({ type: 'answer', sdp }).catch(e => { if (mine()) endLive(e.message) }),
    volume: () => gain.gain.setTargetAtTime(levelOf(studio.state.project, path), context.currentTime, 0.02),
    end() { clearTimeout(timer); s.wire?.stop(); setTimeout(() => { peer.close(); worker?.terminate() }, 200); studio.endLine(path, line); void context.close() },
  }
  live.set({ path, is: 'opening', delay: null })
  const say = () => { if (mine() && live.state.is === 'on') live.set({ delay: Math.round(holds + there / 2 + 1.4 + plugin / 48 + 1000 * (context.outputLatency || context.baseLatency || 0)) }) }
  const news = (n: News) => {
    if (!mine()) return
    if ('open' in n) { clearTimeout(timer); s.since = performance.now(); live.set({ is: 'on' }) }
    else if ('over' in n) lost()
    else { there = there ? there + (n.there - there) / 8 : n.there; plugin = n.plugin; say() }
  }
  // The network changed, or the PC went away. One try to come back.
  const lost = () => { if (!mine()) return; if (live.state.is === 'on' && !retry && performance.now() - s.since > 3000) void goLive(path, true); else endLive('The direct line to the studio PC broke off') }
  peer.onconnectionstatechange = () => { if (peer.connectionState === 'failed' && mine()) { if (live.state.is === 'on') lost(); else void refused().then(no => { if (mine()) endLive(no ? 'This browser may not reach the studio PC. Allow "Local network" in the settings of this site.' : noWay) }) } }

  try {
    const channel = peer.createDataChannel('live', { ordered: false, maxRetransmits: 0 })
    // It can only move to a worker right now, before anything happens on it, and not in every browser.
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      const order = (o: Order, move: Transferable[] = []) => worker!.postMessage(o, move)
      order({ channel, speaker }, [channel as unknown as Transferable, speaker])
      worker.onmessage = ({ data }: MessageEvent<News>) => news(data)
      s.wire = { play: key => order({ play: key }), stay: on => order({ stay: on }), stop: () => order({ stop: true }) }
    } catch { worker?.terminate(); worker = undefined; s.wire = wire(channel, speaker, news) }

    const found = new Promise<void>(done => {
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') done() }
      setTimeout(done, 2000)
    })
    await Promise.all([context.audioWorklet.addModule(new URL('./buffer.js', import.meta.url)), peer.setLocalDescription()])
    const node = new AudioWorkletNode(context, 'live', { numberOfInputs: 0, outputChannelCount: [2] })
    node.port.postMessage({ line: hears }, [hears])
    node.port.onmessage = ({ data }) => { holds = data.holds; say() }
    node.connect(gain).connect(context.destination)
    await found
    if (!mine()) return
    studio.openLine(path, line, peer.localDescription!.sdp)
    timer = setTimeout(() => { if (mine()) endLive(noWay) }, 60_000)
  } catch (e) { if (mine()) endLive(`This browser can't play live: ${(e as Error).message}`) }
}

studio.lines = ({ line, answer, over, why }) => {
  if (session?.line !== line) return
  if (answer) session.answer(answer)
  if (over) endLive(why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}` : undefined)
}
let project = studio.state.project, id = studio.state.id
studio.subscribe(() => {
  const s = studio.state
  if (s.project === project && s.id === id) return
  const other = s.id !== id
  project = s.project; id = s.id
  if (session && other) endLive(); else session?.volume()
})
