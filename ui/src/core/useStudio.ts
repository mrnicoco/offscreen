import { useSyncExternalStore } from 'react'
import { type State, studio } from './studio.ts'

// Follows one part of the studio. The function must return something that stays the same until it changes:
// a part of the state, or a number, text or boolean calculated from it.
export const useStudio = <T>(choose: (state: State) => T): T => useSyncExternalStore(studio.subscribe, () => choose(studio.state))
