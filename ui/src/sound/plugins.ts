// The plugins of the studio PC, for the menus.
import { getProgram } from '../app/program.ts'
import { type MenuItem, openMenu } from '../controls/menu.tsx'
import { studio } from '../core/studio.ts'
import type { Plugin } from '../core/types.ts'
import { openPluginWindow } from '../window/view.ts'
import { fresh } from './edits.ts'
import { searchTitle } from './search.ts'
import { idOf, type Obj } from './types.ts'

export const pluginOf = (p: Plugin, beside: Obj[] = []): Obj => ({ id: fresh([...beside.map(idOf), 'plugins'], p.name), name: p.name, plugin: p.plugin })

// The entry of a menu that leads to the list of plugins. A server without a studio PC has none. `run` adds the plugin and
// returns its address, and then its window opens.
export function pluginItems(place: Element, kind: 'instrument' | 'effect', run: (p: Plugin) => string): MenuItem[] {
  const { computer, plugins, searching } = studio.state
  if (computer === null) return []
  if (!computer) return ['-', { label: 'The studio PC with your plugins is not connected', disabled: true, run() {} }, { label: 'Download the program for the PC', hint: 'Windows', run: getProgram }]
  const fits = plugins.filter(p => !p.problem && !!p.instrument === (kind === 'instrument')).sort((a, b) => a.name.localeCompare(b.name))
  return ['-', { label: 'Plugin of the studio PC…', run: () => openMenu(place, [
    { title: searchTitle(studio.state) ?? (fits.length ? 'Plugins of the studio PC' : `The studio PC has no ${kind} plugins`), ...(searching ? { live: s => searchTitle(s) ?? 'The search is over. Open this menu again to see all' } : {}) },
    ...fits.map((p): MenuItem => ({ label: p.name, ...(p.maker ? { hint: p.maker } : {}), run: () => openPluginWindow(run(p)) })),
    '-', { label: 'Search for new plugins', disabled: searching, run: () => studio.searchPlugins() },
  ], 'Plugins') }]
}
