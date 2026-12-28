# Between the plugin program and the server

The program opens one WebSocket to `<server>/plugins`, with `Authorization: Bearer <token>`. The token comes from the login that connectors use (OAuth 2.1 with PKCE, returning to `http://127.0.0.1:<port>/connected`). Every 20 seconds, and once at the beginning, the program sends a WebSocket ping and the plain text `ping`, which the server answers with the text `pong`. A computer that was silent for a minute counts as gone, for example because it sleeps. Files go over HTTPS with the same token.

A **layer** is any text that names one place where plugins play. The server chooses it, and it must differ between projects. Each layer has a process of its own, with its plugins loaded. Times are in samples at 48 kHz, from the start of the job.

## The server says

| | |
| --- | --- |
| `{"do": "job", layer, project, key, job, places, again}` | What the layer plays (see "Plugins of another computer" in `engine/README.md`). Takes the place of the job before, and stops what was asked for it. The same key again changes nothing, so a server that forgets can repeat it, unless `again` is true: then the plugins start afresh. `places` holds a name for each plugin in the `chain`, which comes back as `at` |
| `{"do": "render", layer, ref, from, to}` | Send this part now. Ask from the playhead after a change, and before `bake` |
| `{"do": "bake", layer, after}` | Play the whole job, and put the file into the project under the key. If it is still on the PC, it is only sent. `after` waits for that many seconds, so that a row of changes makes one bake |
| `{"do": "window", layer, index, open}` | Open or close the window of a plugin. `index` is its place in the `chain` of the job |
| `{"do": "describe", plugin}` | List the parameters of a plugin |
| `{"do": "list"}` | Send the list of plugins again |
| `{"do": "scan"}` | Look for new plugins |
| `{"do": "close", layer}` | Unload the plugins. After 20 quiet minutes, this happens by itself |

## The program says

| | |
| --- | --- |
| `{"type": "hello", protocol, computer, plugins}` | First, on each connection. Nothing asked before it is remembered, except jobs |
| `{"type": "plugins", computer, plugins}` | The list grew during a search. `"ready"` has the same form, and tells that the search is over |
| `{"type": "scanning", done, of, name}` | Before each file that a search opens: how many are done, of how many, and its name. The name is empty at the end |
| `{"type": "described", plugin, from, of, parameters}` | Up to 500 at once: `id`, `name`, `initial`, `value`, and if known `unit`, `group`, `steps`, and `reads`, how evenly spaced values are written |
| `{"type": "baking", layer, project, key, done}` | From 0 to 1, about twice a second |
| `{"type": "baked", layer, project, key}` | The file has arrived |
| `{"type": "window", layer, index, at, open}` | It opened or closed |
| `{"type": "changed", layer, project, index, at, moved, holding, state}` | Somebody changed the plugin in its window. `moved` holds parameters and their new values |
| `{"type": "problem", layer, message, crashed}` | What was asked for this layer is dropped. A bake is tried once more after a crash. Without a `layer`, it is about the program |

A plugin in a list has `plugin` (its class), `name`, `maker`, `version`, `kinds`, `instrument`, or a `problem`.

Pieces of a `render` are binary: the size of the JSON as a 32-bit little-endian integer, the JSON `{"type": "piece", layer, ref, from, frames, end}`, and 32-bit float stereo sound. No sound means silence. After `end`, only silence follows.

## A knob in the window

While a knob is held, `changed` comes about six times a second with `"holding": true` and without a `state`. Ask for `render` again to hear it. A `render` always plays the plugin as it is now.

Once it is released, `state` names a new file that is already in the project. The same happens after a preset is chosen, at the latest when the person goes to another window. The server makes one edit out of it: the new state, and the moved parameters that the project sets to a fixed number. The next job then has another key. If it has the same one, the server sends it with `again`.

## Files

| | |
| --- | --- |
| `GET /files/<project>/<file>` | The states and recordings that a job names |
| `PUT /api/projects/<project>/plugins/<sha-256>.vstpreset` | A state, named after its content |
| `PUT /api/projects/<project>/baked/<key>.wav?from=&size=` | A bake: 48 kHz stereo in 32-bit float, in parts of 8 MiB. The silence at the end is cut |
