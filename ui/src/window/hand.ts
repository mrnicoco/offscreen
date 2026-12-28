// Collects what the mouse and the keys do in the window of a plugin, and sends it in few messages: the server counts them,
// and what happens in between is not worth one. Each also says which picture arrived last, so that the next ones come.
import type { Hand, HandEvent } from '../core/server.ts'

const step = 50, quiet = 5000, holding = 1000  // milliseconds between two messages, also when nothing or one button happens

export class Collector {
  #send: (hand: Hand) => void
  #events: HandEvent[] = []
  #seen = 0
  #whole = false
  #held = new Set<number>()
  #last = -Infinity
  #timer: ReturnType<typeof setTimeout> | undefined
  #due = Infinity

  constructor(send: (hand: Hand) => void) { this.#send = send }

  do(e: HandEvent) {
    const last = this.#events.at(-1)
    if (e.do === 'move' && last?.do === 'move') this.#events.pop()
    if (e.do === 'wheel' && last?.do === 'wheel' && last.keys === e.keys) { this.#events.pop(); e = { ...e, across: last.across + e.across, down: last.down + e.down } }
    if (e.do === 'down') this.#held.add(e.button)
    if (e.do === 'up') this.#held.delete(e.button)
    this.#events.push(e)
    this.#within(step)
  }
  saw(n: number) { this.#seen = n; this.#within(step) }
  whole() { this.#whole = true; this.#within(step) }
  stop() { clearTimeout(this.#timer); this.#due = Infinity; this.#events = []; this.#held.clear(); this.#send({ over: true }) }

  #within(ms: number) {
    const now = performance.now(), due = Math.max(now, this.#last + ms)
    if (due >= this.#due) return
    clearTimeout(this.#timer)
    this.#due = due
    this.#timer = setTimeout(() => this.#go(), due - now)
  }
  #go() {
    const events = this.#events, whole = this.#whole
    this.#events = []; this.#whole = false; this.#due = Infinity; this.#last = performance.now()
    this.#send({ seen: this.#seen, ...(whole ? { whole } : {}), ...(events.length ? { events } : {}) })
    this.#within(this.#held.size ? holding : quiet)
  }
}

// Turns the steps of a wheel or a trackpad into whole notches, because many plugins know nothing smaller.
export class Notches {
  #across = 0
  #down = 0
  take(e: { deltaX: number; deltaY: number; deltaMode: number }): { across: number; down: number } | undefined {
    const size = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 60
    this.#across += e.deltaX / size; this.#down += e.deltaY / size
    const across = Math.trunc(this.#across), down = Math.trunc(this.#down)
    if (!across && !down) return
    this.#across -= across; this.#down -= down
    return { across: Math.max(-50, Math.min(50, across)), down: Math.max(-50, Math.min(50, down)) }
  }
}

export const mac = typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform)
type Keys = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
// Command counts as Control, as people know it from their own computer.
export const keysOf = (e: Keys) => (e.shiftKey ? 1 : 0) | (e.ctrlKey || e.metaKey ? 2 : 0) | (e.altKey ? 4 : 0)

const named = /^(Enter|Escape|Backspace|Delete|Tab|Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down)|Insert|F\d+)$/
export function keyOf(e: Keys & { key: string; code: string }): { key: string; keys: number } | undefined {
  const keys = keysOf(e)
  if (named.test(e.key)) return { key: e.key, keys }
  if ([...e.key].length !== 1) return
  if (keys & 2) return { key: (/^Key(.)$/.exec(e.code) && /[a-z]/i.test(e.key) ? e.key : /^(?:Key|Digit)(.)$/.exec(e.code)?.[1] ?? e.key).toLowerCase(), keys }
  return { key: e.key, keys: 0 }  // Shift and Option are in the letter already
}
