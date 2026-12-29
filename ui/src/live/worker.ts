import { type Key, type News, type Wire, wire } from './wire.ts'

export type Order = { channel: RTCDataChannel; speaker: MessagePort } | { play: Key } | { stay: boolean } | { stop: true }
let line: Wire | undefined
onmessage = ({ data }: MessageEvent<Order>) => {
  if ('channel' in data) line = wire(data.channel, data.speaker, (news: News) => postMessage(news))
  else if ('play' in data) line?.play(data.play)
  else if ('stay' in data) line?.stay(data.stay)
  else { line?.stop(); close() }
}
