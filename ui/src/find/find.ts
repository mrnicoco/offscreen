// Which window is open over the studio.
import { Store } from '../core/store.ts'
export type Window = 'find' | 'keys' | 'project' | 'export' | 'instruments' | 'tutorial' | null
export const windows = new Store<{ open: Window }>({ open: null })
export const openWindow = (open: Window) => windows.set({ open })
