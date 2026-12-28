// What the column on the right shows below the picture.
import { Store } from '../core/store.ts'
import { type Screen, studio } from '../core/studio.ts'

export type Side = 'position' | 'comments' | 'history'
export const side = new Store<{ tab: Side; comment: string | null; writing: number }>({ tab: 'comments', comment: null, writing: 0 })
// The screen for the mix starts with the place of the chosen sound, and the mixer below.
export function turnTo(screen: Screen) {
  studio.turnTo(screen)
  if (screen === 'mix') { side.set({ tab: 'position' }); if (!['mixer', 'movement'].includes(studio.state.tab)) studio.show('mixer') }
}
export const showComment = (id: string) => side.set({ tab: 'comments', comment: id })
export const writeComment = () => side.set({ tab: 'comments', writing: side.state.writing + 1 })
