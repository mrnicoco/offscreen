// Evens out the network: blocks of sound arrive from the studio PC a little early or late, and leave in a steady stream. It runs
// in the audio thread of the browser, which loads this file as it is, so it is JavaScript.
//
// It holds as little as the network allows. When a block comes too late, the sound waits for it, and from then on everything is
// that much later. Once the last ten seconds would have done with less, it catches up: at once where nothing sounds, and
// otherwise by playing a few thousandths faster. This also follows the clock of the PC, which never runs exactly like ours.
const size = 128, places = 1024
const spare = 176            // frames that should be left in the worst moment: a block that just misses its turn costs 128
const most = 12000          // more than this is an old story
const outage = 1920         // a longer gap is a hole, and waiting for it would make everything late
const window = 40, bucket = 12000  // the last ten seconds, in quarters

export class Buffer {
  constructor() {
    this.blocks = new Array(places)  // { number, sound } by number, where no sound is silence
    this.newest = -1; this.at = this.from = 0; this.asleep = true
    this.usual = 256                 // what is left after a read, most of the time
    this.speed = 1; this.moved = 0
    this.lows = []; this.low = Infinity; this.counted = 0
    this.waited = 0; this.gain = 0; this.left = 0; this.right = 0
    this.lost = 0; this.holes = 0    // blocks that never came in time, and times without sound
  }

  // `sound` is stereo, or nothing for silence.
  push(number, sound) {
    if (this.asleep) {
      if (number <= this.newest) return  // it was overtaken by the news that nothing sounds
      this.asleep = false; this.waited = 0; this.gain = 1
      this.newest = number - 1; this.from = number * size; this.at = this.from - this.usual
      this.lows = []; this.low = Infinity; this.counted = 0
    }
    if ((number + 1) * size <= this.at) { ++this.lost; return }
    this.blocks[number % places] = { number, sound }
    if (number > this.newest) this.newest = number
  }
  rest() { this.asleep = true }      // the PC sends nothing until somebody plays

  get ahead() { return (this.newest + 1) * size - this.at }

  // The block of a frame, or nothing if it is missing.
  block(frame) { const n = Math.floor(frame / size), b = this.blocks[((n % places) + places) % places]; return b && b.number === n ? b : undefined }
  sample(frame, side) { const b = this.block(frame); return b && (b.sound ? b.sound[2 * (frame - b.number * size) + side] : 0) }

  read(left, right) {
    const frames = left.length
    if (this.ahead > most) this.jump()
    for (let i = 0; i < frames; ++i) {
      const start = Math.floor(this.at), part = this.at - start, starved = !this.asleep && this.ahead < 3
      const here = starved || this.asleep ? undefined : this.block(start)
      if (!here && (this.asleep || start >= this.from)) {
        // Fades away instead of a click, and comes back the same way.
        if (starved && this.waited++ === 0) ++this.holes
        this.left *= 0.95; this.right *= 0.95; this.gain = 0
        left[i] = this.left; right[i] = this.right
        if (!starved && !this.asleep) this.at += 1
        continue
      }
      if (this.waited) { if (this.waited > outage) this.jump(); this.waited = 0; --i; continue }
      if (this.gain < 1) this.gain = Math.min(1, this.gain + 1 / 48)
      for (let side = 0; side < 2; ++side) {
        let x = this.sample(start, side) ?? 0
        if (part) {  // between two samples: a smooth line through four
          const a = this.sample(start - 1, side) ?? x, c = this.sample(start + 1, side) ?? x, d = this.sample(start + 2, side) ?? c
          x += 0.5 * part * (c - a + part * (2 * a - 5 * x + 4 * c - d + part * (3 * (x - c) + d - a)))
        }
        if (side) right[i] = this.right = x * this.gain; else left[i] = this.left = x * this.gain
      }
      this.at += this.speed; this.moved += this.speed - 1
    }
    if (!this.asleep) this.steer(frames)
  }

  jump() { this.at = (this.newest + 1) * size - this.usual - size; this.gain = 0; this.lows = []; this.low = Infinity; this.counted = 0 }

  steer(frames) {
    const ahead = this.ahead
    this.usual += (Math.max(spare, ahead) - this.usual) / 200
    this.low = Math.min(this.low, this.waited ? 0 : ahead + this.moved)
    if (this.waited) { this.lows = []; this.low = Infinity; this.counted = 0; this.speed = 1; return }
    if ((this.counted += frames) >= bucket) { this.lows.push(this.low); if (this.lows.length > window) this.lows.shift(); this.low = Infinity; this.counted = 0 }
    if (this.lows.length < 4) return void (this.speed = 1)
    const left = Math.min(this.low, ...this.lows) - this.moved - spare
    this.speed = left < -16 ? 0.9995 : left > 32 && this.lows.length === window ? 1 + 0.004 * Math.min(1, left / 256) : 1
    // Whole frames sound exactly as they came.
    if (this.speed === 1 && this.at % 1) { const by = Math.ceil(this.at) - this.at; this.at += by; this.moved += by }
    if (left > size + 32 && this.lows.length === window) {
      const n = Math.floor(this.at / size), now = this.block(n * size), next = this.block((n + 1) * size)
      if (now && next && !now.sound && !next.sound) { this.at += size; this.moved += size }
    }
  }
}

if (globalThis.registerProcessor) registerProcessor('live', class extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Buffer(); this.reads = 0
    this.port.onmessage = ({ data }) => { data.line.onmessage = e => this.hear(e.data) }
  }
  hear(packet) {
    const head = new DataView(packet), kind = head.getUint8(0)
    if (kind === 3) this.buffer.rest(); else this.buffer.push(head.getUint32(4, true), kind === 1 ? new Float32Array(packet, 8) : undefined)
  }
  process(_, [[left, right = left]]) {
    this.buffer.read(left, right)
    if (++this.reads % 100 === 0) this.port.postMessage({ holds: this.buffer.usual / 48, lost: this.buffer.lost, holes: this.buffer.holes })
    return true
  }
})
