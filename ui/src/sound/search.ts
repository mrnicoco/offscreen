import type { State } from '../core/studio.ts'

// How far the search for plugins on the studio PC is.
export const searchTitle = ({ searching, scan }: Pick<State, 'searching' | 'scan'>): string | undefined =>
  !searching ? undefined : scan?.name ? `Checking plugin ${scan.done + 1} of ${scan.of}: ${scan.name}` : 'Still searching for plugins'
