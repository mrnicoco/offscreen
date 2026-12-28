// The page's end of the direct line to the studio PC. It runs in a worker where the browser allows it, so that a busy page never
// holds up the sound. plugin-host/PROTOCOL.md describes the packets.
export type Key = [status: number, a: number, b: number]
export type Wire = { play(key: Key): void; stay(on: boolean): void; stop(): void }
export type News = { open: true } | { over: true } | { there: number; plugin: number; late: number }  // milliseconds to the PC and back, samples, and blocks

const kept = 24                      // events that each packet repeats
export const again = [4, 12, 30, 80]  // milliseconds until the last ones are sent once more, in case the network lost them

/** The last events, each time with the number of the first. */
export function packetOf(keys: Key[], next: number): ArrayBuffer {
  const packet = new ArrayBuffer(8 + 4 * keys.length), view = new DataView(packet)
  view.setUint8(0, 1); view.setUint8(1, keys.length); view.setUint32(4, next - keys.length, true)
  keys.forEach((key, i) => key.forEach((x, k) => view.setUint8(8 + 4 * i + k, x)))
  return packet
}

export function wire(channel: RTCDataChannel, speaker: MessagePort, tell: (news: News) => void): Wire {
  let last: Key[] = [], next = 0, stays = false, over = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const send = (data: ArrayBuffer) => { if (channel.readyState === 'open') try { channel.send(data) } catch { /* it is closing */ } }
  const ping = () => {
    const packet = new ArrayBuffer(16), view = new DataView(packet)
    view.setUint8(0, 2); view.setUint8(1, stays ? 1 : 0); view.setFloat64(8, performance.now(), true)
    send(packet)
  }
  const pinging = setInterval(ping, 250)
  const stop = () => { over = true; clearInterval(pinging); for (const t of timers) clearTimeout(t); channel.close() }
  channel.binaryType = 'arraybuffer'
  channel.onopen = () => { ping(); tell({ open: true }) }
  channel.onclose = () => { if (!over) { stop(); tell({ over: true }) } }
  channel.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    const view = new DataView(data)
    if (view.getUint8(0) !== 4) return speaker.postMessage(data, [data])
    tell({ there: performance.now() - view.getFloat64(8, true), plugin: view.getUint32(16, true), late: view.getUint32(20, true) })
  }
  if (channel.readyState === 'open') channel.onopen(new Event('open') as RTCDataChannelEvent)
  return {
    play(key) {
      last = [...last, key].slice(-kept); ++next
      const packet = packetOf(last, next)
      send(packet)
      for (const ms of again) { const t = setTimeout(() => { timers.delete(t); send(packet) }, ms); timers.add(t) }
    },
    stay(on) { stays = on; ping() },
    stop,
  }
}
