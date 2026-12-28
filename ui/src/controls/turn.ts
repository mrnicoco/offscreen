// Changes one setting by hand, in the same way for a drag, the wheel, the keys and typing.
import { type Gesture, studio } from '../core/studio.ts'
import type { Spec } from '../core/types.ts'
import type { Found } from '../sound/address.ts'
import { baseOf } from '../sound/evaluate.ts'
import { format, fromKnob, tidy, toKnob, wrap } from './scale.ts'

// "Boom, Body, Compressor: Threshold −12 dB"
export const describe = (found: Found, value: number) => {
  const names = found.trail.map(s => s.name)
  return `${names.slice(-4, -1).join(', ')}: ${names.at(-1)} ${format(found.spec!, value)}`
}

export function setTo(found: Found, value: number) {
  studio.edit(describe(found, value), [{ op: 'set', at: found.at, value: tidy(value) }])
}
export function reset(found: Found) {
  if (baseOf(found.value, found.spec!) !== found.spec!.initial) setTo(found, found.spec!.initial)
}

export type Turn = { by(distance: number): void; end(): void; cancel(): void }
export function turn(found: Found): Turn {
  const spec: Spec = found.spec!, from = baseOf(found.value, spec)
  let position = toKnob(spec, from), value = from, gesture: Gesture | undefined
  return {
    by(distance) {
      position = spec.round ? (wrap((position + distance) * 360 - 180) + 180) / 360 : Math.min(1, Math.max(0, position + distance))
      value = tidy(fromKnob(spec, position))
      gesture ??= studio.gesture()
      gesture.update([{ op: 'set', at: found.at, value }])
    },
    end() { if (value === from) gesture?.cancel(); else gesture?.commit(describe(found, value)) },
    cancel() { gesture?.cancel() },
  }
}

// The wheel and the arrow keys have no end of their own, so a short rest makes one edit of all their steps.
let resting: { at: string; turn: Turn; timer: ReturnType<typeof setTimeout> } | undefined
export function nudge(found: Found, distance: number) {
  if (resting?.at !== found.at) { settle(); resting = { at: found.at, turn: turn(found), timer: 0 as never } }
  clearTimeout(resting.timer)
  resting.turn.by(distance)
  resting.timer = setTimeout(settle, 450)
}
export function settle() {
  if (!resting) return
  clearTimeout(resting.timer)
  resting.turn.end()
  resting = undefined
}
