// What the column on the right shows below the picture.
import { Store } from '../core/store.ts'

export type Side = 'comments' | 'history'
export const side = new Store<{ tab: Side; comment: string | null; writing: number }>({ tab: 'comments', comment: null, writing: 0 })
export const showComment = (id: string) => side.set({ tab: 'comments', comment: id })
export const writeComment = () => side.set({ tab: 'comments', writing: side.state.writing + 1 })
