// The test of the car: what arrives in stereo, what the microphone does to it, and how long the car takes to come back.
import { Store } from '../core/store.ts'
import { made, pause, session, Speaker, use, wav } from './sound.ts'

export type Step = 'start' | 'stereo' | 'asked-stereo' | 'mic' | 'asked-mic' | 'back' | 'over'
export const check = new Store({ step: 'start' as Step, lines: [] as string[], problem: '' })
const note = (line: string) => check.set({ lines: [...check.state.lines, line] })

const speaker = new Speaker(), tau = 2 * Math.PI
const edge = (t: number, length: number) => Math.min(1, t / 0.02, (length - t) / 0.02)  // no clicks
// A bright hiss between about 6 and 16 kHz. A phone call can't carry it.
function hiss() { let a = 0, b = 0; return () => { const x = 2 * Math.random() - 1, y = x - 2 * a + b; b = a; a = x; return y / 4 } }

const left = hiss(), right = hiss()
export const stereo = () => made(6.2, t => t < 1 ? [0.3 * Math.sin(tau * 330 * t) * edge(t, 1), 0] : t >= 1.2 && t < 2.2 ? [0, 0.3 * Math.sin(tau * 440 * t) * edge(t - 1.2, 1)]
  : t >= 2.6 && t < 4 ? [0.35 * left() * edge(t - 2.6, 1.4), 0] : t >= 4.4 && t < 5.8 ? [0, 0.35 * right() * edge(t - 4.4, 1.4)] : [0, 0])
export const pitches = [500, 2000, 3500, 6000, 9000, 12000]
const each = 0.6, quiet = 1
export const ladder = () => made(quiet + pitches.length * each, t => {
  const i = Math.floor((t - quiet) / each)
  if (t < quiet || i >= pitches.length) return [0, 0]
  const x = 0.3 * Math.sin(tau * pitches[i]! * t) * edge((t - quiet) % each, each)
  return [x, x]
})

export async function testStereo() {
  use('playback'); check.set({ step: 'stereo', lines: [], problem: '' })
  note(`Appareil : ${navigator.userAgent}`)
  note(`Réglage du son par la page : ${session ? 'oui' : 'non'}`)
  try { await speaker.play(wav(stereo())); check.set({ step: 'asked-stereo' }) } catch (e) { fail(e) }
}
export function heardStereo(sides: boolean, bright: boolean) { note(`Micro fermé : gauche et droite ${sides ? 'séparées' : 'mélangées'}, souffle aigu ${bright ? 'net' : 'absent ou étouffé'}`); check.set({ step: 'mic' }) }

const fail = (e: unknown) => { use('playback'); check.set({ step: 'over', problem: (e as Error).message }) }
const middle = (x: number[]) => x.toSorted((a, b) => a - b)[Math.floor(x.length / 2)] ?? -Infinity

let closed = 0
export async function testMic() {
  let stream: MediaStream | undefined, audio: AudioContext | undefined
  check.set({ step: 'mic', problem: '' })
  try {
    use('play-and-record')
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    const track = stream.getAudioTracks()[0]!, set = track.getSettings()
    note(`Micro utilisé : ${track.label || 'sans nom'}${set.sampleRate ? `, ${set.sampleRate} Hz` : ''}`)
    audio = new AudioContext()
    await audio.resume()
    const ear = new AnalyserNode(audio, { fftSize: 4096, smoothingTimeConstant: 0 })
    audio.createMediaStreamSource(stream).connect(ear)  // it goes nowhere else, so nothing whistles
    const bins = new Float32Array(ear.frequencyBinCount), near = (hz: number) => { const b = Math.round(hz / (audio!.sampleRate / ear.fftSize)); return b + 2 < bins.length ? Math.max(...bins.subarray(b - 2, b + 3)) : -Infinity }
    // The car can be a second late, so each pitch is looked for during the whole test, and compared with the usual noise there.
    const seen = pitches.map(() => [] as number[])
    let going = true
    const played = speaker.play(wav(ladder())).finally(() => { going = false })
    const until = () => going
    while (until()) { ear.getFloatFrequencyData(bins); pitches.forEach((hz, i) => seen[i]!.push(near(hz))); await pause(40) }
    await played
    for (let i = 0; i < 30; ++i) { ear.getFloatFrequencyData(bins); pitches.forEach((hz, k) => seen[k]!.push(near(hz))); await pause(40) }
    // A pitch counts when it is 12 dB over the noise for a while, and not a mere rest, 35 dB under the strongest one.
    const loud = seen.map(x => x.toSorted((a, b) => b - a)[Math.min(6, x.length - 1)]!), strongest = Math.max(...loud)
    const found = seen.map((x, i) => loud[i]! >= middle(x) + 12 && loud[i]! >= strongest - 35), top = pitches.filter((_, i) => found[i]).at(-1)
    note(`Sons repérés par le micro pendant l’écoute : ${pitches.map((hz, i) => `${hz / 1000} kHz ${found[i] ? 'oui' : 'non'}`).join(', ')}`)
    note(top === undefined ? 'Le micro n’a rien capté : monte le volume et recommence.' : top >= 6000 ? 'Micro ouvert, les aigus passent : le mode simultané paraît possible.' : 'Micro ouvert, aucun aigu capté au-dessus de 4 kHz : son d’appel, ou micro limité.')
    check.set({ step: 'asked-mic' })
  } catch (e) { fail(new Error((e as Error).name === 'NotAllowedError' ? 'Le micro est refusé. Autorise-le dans les réglages de Safari.' : (e as Error).message)) }
  finally { stream?.getTracks().forEach(t => t.stop()); void audio?.close(); use('playback'); closed = performance.now() }
}
export async function heardMic(where: 'car' | 'phone' | 'dull') {
  note(`Micro ouvert, le son sortait : ${{ car: 'dans la voiture, clair', phone: 'du téléphone', dull: 'dans la voiture, étouffé' }[where]}`)
}

// Repeats the bright hiss from side to side until the person hears it well again.
export function testBack() {
  check.set({ step: 'back' })
  closed = performance.now()
  const l = hiss(), r = hiss()
  void speaker.play(wav(made(2, t => (t % 1 < 0.5 ? [0.35 * l() * edge(t % 0.5, 0.5), 0] : [0, 0.35 * r() * edge(t % 0.5, 0.5)]))), true).catch(fail)
}
export function isBack(yes: boolean) {
  speaker.stop()
  note(yes ? `Micro refermé : la stéréo claire est revenue, ${((performance.now() - closed) / 1000).toFixed(1)} s après le début du son` : 'Micro refermé : la stéréo claire n’est pas revenue')
  check.set({ step: 'over' })
}
export const quit = () => { speaker.stop(); check.set({ step: 'start', lines: [], problem: '' }) }
