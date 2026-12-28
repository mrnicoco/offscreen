// Which plugin of the studio PC shows its window on this page.
import { Store } from '../core/store.ts'
import { studio } from '../core/studio.ts'

export const view = new Store<{ at: string | null }>({ at: null })
export const download = 'https://github.com/mrnicoco/offscreen/releases/download/plugin-program/offscreen-plugins.exe'

// This page may be on the studio PC itself, where the window opens anyway, and where one mouse can't be in two places.
export const onWindows = typeof navigator !== 'undefined' && /Win/.test(navigator.platform)

export function showPluginWindow(at: string) {
  if (view.state.at && view.state.at !== at) studio.openWindow(view.state.at, false)
  view.set({ at })
  studio.openWindow(at, true)
}
export const openPluginWindow = (at: string) => { if (studio.state.shows && !onWindows) showPluginWindow(at); else studio.openWindow(at, true) }
