// Plays the pieces of sound that the worker calculates. It runs in the audio thread of the browser, which loads this file
// as it is, so it is JavaScript.
const soft = 240  // samples of the fade between before and after a jump

class Speaker extends AudioWorkletProcessor {
  constructor() {
    super()
    this.jump = 0; this.pieces = []; this.at = 0; this.leaving = undefined; this.faded = soft
    this.port.onmessage = ({ data }) => {
      if (data.worker) { this.worker = data.worker; this.worker.onmessage = e => this.hear(e.data); return }
      this.jump = data.jump
      if (this.pieces.length) this.leaving = { sound: this.pieces[0].sound, at: this.at, faded: 0 }
      this.pieces = []; this.at = 0; this.faded = 0
    }
  }
  hear(piece) { if (piece.jump === this.jump) this.pieces.push(piece) }

  process(_, [[left, right = left]]) {
    for (let i = 0; i < left.length && this.pieces.length; ++i) {
      const piece = this.pieces[0], { sound, jump } = piece
      if (this.at === 0) {
        const { from, peaks, reductions, last } = piece
        this.port.postMessage({ jump, time: currentTime + i / sampleRate, seconds: sound.length / 2 / sampleRate, from, peaks, reductions, last })
      }
      const gain = this.faded < soft ? ++this.faded / soft : 1
      left[i] = sound[2 * this.at] * gain; right[i] = sound[2 * this.at + 1] * gain
      if (++this.at === sound.length / 2) { this.worker.postMessage({ jump, frames: this.at }); this.pieces.shift(); this.at = 0 }
    }
    const old = this.leaving
    if (old) {
      for (let i = 0; i < left.length && old.faded < soft && old.at < old.sound.length / 2; ++i, ++old.at) {
        const gain = 1 - ++old.faded / soft
        left[i] += old.sound[2 * old.at] * gain; right[i] += old.sound[2 * old.at + 1] * gain
      }
      if (old.faded === soft || old.at === old.sound.length / 2) this.leaving = undefined
    }
    return true
  }
}
registerProcessor('speaker', Speaker)
