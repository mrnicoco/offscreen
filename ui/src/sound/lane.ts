// Which tool draws on a curve, and which of its points is in hand. The line and its buttons can sit in different panels.
import { useSyncExternalStore } from 'react'

export type Lane = { tool: 'points' | 'draw'; point: number | null }
const usual: Lane = { tool: 'points', point: null }
const lanes = new Map<string, Lane>(), listeners = new Set<() => void>()

export const laneOf = (at: string) => lanes.get(at) ?? usual
export function setLane(at: string, change: Partial<Lane>) {
  lanes.set(at, { ...laneOf(at), ...change })
  for (const l of listeners) l()
}
export const useLane = (at: string) => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => laneOf(at))
