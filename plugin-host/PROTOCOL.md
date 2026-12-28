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
| `{"do": "hand", layer, at, seen, whole, over, events}` | Somebody looks at an open window from elsewhere. See "A window on another computer" |
| `{"do": "live", layer, line, offer}` | Somebody wants to play the layer at once, from a page. With `over` in place of the `offer`, no longer. See "Playing live" |
| `{"do": "describe", plugin}` | List the parameters of a plugin |
| `{"do": "list"}` | Send the list of plugins again |
| `{"do": "scan"}` | Look for new plugins |
| `{"do": "update"}` | Get the newest program, and install it once nothing plays and no window is open. Only for a program that says `update` |
| `{"do": "close", layer}` | Unload the plugins. After 20 quiet minutes, this happens by itself |

## The program says

| | |
| --- | --- |
| `{"type": "hello", protocol, shows, live, version, computer, plugins}` | First, on each connection. Nothing asked before it is remembered, except jobs |
| `{"type": "plugins", computer, plugins}` | The list grew during a search. `"ready"` has the same form, and tells that the search is over. `shows` is true if the program knows `hand`, `live` if it knows `live`, and `version` is the date and the commit it was built from. A program that can update itself adds `update`: `{state, version}`, where the state is `none`, `loading`, `ready` (it waits until nothing plays), `installing` or `failed` (that version did not start, so the one before is back) |
| `{"type": "scanning", done, of, name}` | Before each file that a search opens: how many are done, of how many, and its name. The name is empty at the end |
| `{"type": "described", plugin, from, of, parameters}` | Up to 500 at once: `id`, `name`, `initial`, `value`, and if known `unit`, `group`, `steps`, and `reads`, how evenly spaced values are written |
| `{"type": "baking", layer, project, key, done}` | From 0 to 1, about twice a second |
| `{"type": "baked", layer, project, key}` | The file has arrived |
| `{"type": "window", layer, index, at, open}` | It opened or closed |
| `{"type": "live", layer, line, answer}` | The answer to an offer. With `over` and `why` in place of the `answer`, the line has ended |
| `{"type": "changed", layer, project, index, at, moved, holding, state}` | Somebody changed the plugin in its window. `moved` holds parameters and their new values |
| `{"type": "problem", layer, message, crashed}` | What was asked for this layer is dropped. A bake is tried once more after a crash. Without a `layer`, it is about the program |

A plugin in a list has `plugin` (its class), `name`, `maker`, `version`, `kinds`, `instrument`, or a `problem`.

Pieces of a `render` are binary: the size of the JSON as a 32-bit little-endian integer, the JSON `{"type": "piece", layer, ref, from, frames, end}`, and 32-bit float stereo sound. No sound means silence. After `end`, only silence follows.

## A knob in the window

While a knob is held, `changed` comes about six times a second with `"holding": true` and without a `state`. Ask for `render` again to hear it. A `render` always plays the plugin as it is now.

Once it is released, `state` names a new file that is already in the project. The same happens after a preset is chosen, at the latest when the person goes to another window. The server makes one edit out of it: the new state, and the moved parameters that the project sets to a fixed number. The next job then has another key. If it has the same one, the server sends it with `again`.

## A window on another computer

A page sends `hand` while it shows the window: at once with `whole`, then for each group of events and each picture that arrived, and at least every five seconds. After 15 seconds of silence, or with `over`, the pictures stop. The window stays above the others meanwhile.

The program answers in the binary form, with `{"type": "picture", layer, at, n, whole, panes, parts}`. The first of the `panes` is the window, and the others are menus and dialogs of the plugin, each with `id`, `x`, `y`, `wide` and `high`, in pixels from the corner of the window. `parts` are the places that changed, each with the `size` of its JPEG file. The files follow each other. `n` grows by one, and a page that misses one asks for `whole` again. No more than three pictures are on their way before `seen` names the last that arrived, so a slow line gets fewer. There are up to 16 in a second, 4 when nobody touched anything for 20 seconds, and none when nothing changes.

| Event | |
| --- | --- |
| `{"do": "move", x, y, keys}` | `keys` are held: 1 for Shift, 2 for Control, 4 for Alt |
| `{"do": "down", x, y, button, keys}`, `{"do": "up", button}` | 0 left, 1 middle, 2 right. Without a word for three seconds, everything is let go |
| `{"do": "wheel", x, y, across, down, keys}` | In notches |
| `{"do": "key", key, keys}` | A letter, or a name as browsers use it, such as `Enter` |

The program moves the real mouse of the PC, because many plugins ask Windows for it. It only presses where a window of this plugin is, and only types while one is in front. The PC must be unlocked.

Cloudflare counts 20 messages to the server as one request. With a hand that never rests, about 40 messages arrive in a second, or 7,000 requests in an hour, of the 100,000 that are free each day.

## Playing live

A page opens a direct line to the process of a layer: a WebRTC peer connection with one data channel, unordered and without repeats. The server only carries the offer and the answer, each whole, with all addresses in it. `line` is a name that the page makes up. No other server helps to find the way, so both computers have to be in the same network. The last page to ask is the one that plays.

All packets are little-endian and begin with eight bytes: the kind, one byte more, two that are 0, and a number of 32 bits.

| From the page | |
| --- | --- |
| 1, keys | The byte is how many events follow, and the number that of the first. Each is a MIDI message in three bytes, and a 0. A packet repeats the 24 events before it, and comes again a few times within 80 ms, so a lost packet loses no key. If some are missing for good, the program lets go of everything |
| 2, ping | Four times a second. The byte is 1 while somebody records: then a pause is not used for something else. A time in 64 bits follows, which comes back. After 2 seconds without a word, every key is let go, and after 10 the line ends |

| From the program | |
| --- | --- |
| 1, sound | 128 samples of stereo in 32-bit float, every 2.7 ms. The number grows by one |
| 2, silence | The same without the sound |
| 3, rest | Nothing sounded for three seconds. It comes now and then until something does |
| 4, pong | The time of the ping, and two numbers of 32 bits: the latency of the plugins in samples, and how many blocks were late |

Whoever plays comes first. While something sounds, `render` and `bake` wait. During a rest the plugins go on with them, and the next key interrupts that: a bake then starts again from the beginning. A change of the job is heard without a break if the plugins stay the same.

## Files

| | |
| --- | --- |
| `GET /files/<project>/<file>` | The states and recordings that a job names |
| `PUT /api/projects/<project>/plugins/<sha-256>.vstpreset` | A state, named after its content |
| `PUT /api/projects/<project>/baked/<key>.wav?from=&size=` | A bake: 48 kHz stereo in 32-bit float, in parts of 8 MiB. The silence at the end is cut |
