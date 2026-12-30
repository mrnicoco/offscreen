# The Offscreen server

It keeps the projects, runs the engine, and lets a browser and Claude work on the same project at the same time. It needs Node 22.18 or later, and no build step.

```sh
cmake -S engine -B build && cmake --build build -j --target offscreen
cd server && npm ci && npm start
```

Then open http://localhost:4300. It serves the interface once `ui/` is built (`npm ci && npm run build` there), and the small page in `public/` until then.

## On Cloudflare

This is how Offscreen is online, and it fits in the free plan. A Durable Object, the Studio, answers everything and keeps the projects, their history and the login in its database. Recordings, films, bakes and renders are in R2. The engine runs as WebAssembly: in the page for playing, and in Cloudflare for checking edits and for the renders that Claude asks for.

`.github/workflows/cloudflare.yml` puts each change of the main branch online. It needs two secrets of the repository:

| Secret | |
| --- | --- |
| `CLOUDFLARE_TOKEN` | An API token that may edit Workers scripts and R2 storage |
| `ANTHROPIC_API_KEY` | Optional. Lets Claude understand free speech on the car page. Each request is billed to the account of the key |
| `OFFSCREEN_PASSWORD` | 12 characters or more. Until it is there, the address only answers that it waits for a password. A new password logs everybody out |

The address is `https://offscreen.<your name at Cloudflare>.workers.dev`. To run the same thing on your own computer, build `engine/wasm`, and then:

```sh
npx wrangler dev --var OFFSCREEN_PASSWORD:only-for-this-test
```

What is different there:

- The live connection carries edits, not sound. Its first message says `"sound": "browser"`.
- R2 is free up to 10 GB. The server refuses files beyond 9.5 GB, and keeps at most 1 GB of renders: the oldest go first. When the storage is full, the oldest bakes that no project plays make room too. `OFFSCREEN_STORAGE` in `wrangler.jsonc` can set another limit, in bytes.
- Renders wait for each other, because each needs much of the memory.
- Cloudflare sometimes closes a render in the middle. It then starts again by itself, up to five times for a short one.
- A render has 15 minutes at most, one track at a time instead of separate files for all, and 60 MB for the recordings it uses. Those of plugins are read a few seconds at a time, so they hardly count. The page has none of these limits, so an export that needs more is calculated there.

## On a server

Claude can only reach Offscreen at a public address with HTTPS. `compose.yaml` runs the server with Caddy in front, which gets the certificate:

```sh
printf 'OFFSCREEN_DOMAIN=studio.example.com\nOFFSCREEN_PASSWORD=...\n' > .env
docker compose up -d --build
```

Without Docker, or behind another proxy, use these variables. The proxy must keep the `Host` header and let WebSockets through.

| Variable | Default | |
| --- | --- | --- |
| `OFFSCREEN_PASSWORD` | none | 12 characters or more. Without it, the server only accepts to run for its own computer |
| `OFFSCREEN_URL` | `http://localhost:4300` | The public address |
| `OFFSCREEN_HOST`, `PORT` | `127.0.0.1`, `4300` | Where it listens |
| `OFFSCREEN_DATA` | `projects/` | Where the projects are kept. This is the folder to back up |
| `OFFSCREEN_ENGINE` | `build/offscreen` | The engine |

## Connect Claude

In Claude, add a custom connector with the address `https://<your domain>/mcp`. Claude opens a page of your server, where you type the password. Claude Code can do the same:

```sh
claude mcp add --transport http offscreen https://<your domain>/mcp
```

Claude gets a key that lasts one hour and renews itself. To disconnect everything, browsers included, stop the server, delete `.access.json` in the data folder, and start it again.

The commands are `list_projects`, `create_project`, `copy_project`, `read_format`, `read_catalogue`, `read_project`, `edit_project`, `write_pattern`, `read_pattern`, `read_history`, `undo_edit`, `restore_version`, `import_midi`, `export_midi`, `render`, `measure_tracks`, `list_instruments`, `add_instrument`, `list_plugins`, `read_plugin_parameters`, `see_plugin_window` and `use_plugin_window`.

The plugin in [agent-kit/](../agent-kit/README.md) teaches Claude to use them well.

- **`write_pattern`** takes notes in a short form, a line for each voice: `"A3:1@.55 D4:2.5 r:.5 | [D4 F4 A4]:4 |"`, with lengths in beats after `:` and velocities after `@`. A `|` must stand at the end of a bar. `read_pattern` gives the same form.
- **`copy_project`** also copies the recordings, the film, the sounds of plugins and their bakes.
- **`measure_tracks`** gives one table with the loudness of the mix and of each track in each section. Nothing is kept. It stops after about 45 seconds and names the tracks that are left.

- **`list_instruments`** shows the library with the range of each instrument and the keys that switch its ways to play, and **`add_instrument`** puts one on a track. **`bring_instrument`** gets one of the free orchestra VSCO 2 into the library, which `list_instruments` shows with `free`. A large one takes several calls, because Cloudflare allows 50 requests to the web for each.

Claude cannot hear. `render` gives it the loudness (LUFS, ITU-R BS.1770), the peak, the loudest three seconds and the silences, of the whole mix or of one `track`. More on request:

- **`track`** is the address of a track, group, bus or layer. It is heard after its own effects, level and pan, and before the groups around it, its sends and the master. Mutes and solos don't matter, and the project stays as it is.
- **`headphones`** puts every track at its place around the head, see [the format](../engine/README.md#around-the-head-on-headphones). Not together with `stems`.
- **`analysis`** looks for a note that sounds alone, with the help of the notes in the project. It gives the fundamental, 16 harmonics, and the attack from 10 to 90 % of the highest level, and the centre of the power spectrum for everything rendered. Chords and mixes have no fundamental, so it stays `null`.
- **`spectrogram`** is a picture in the answer: 20 Hz to 20 kHz on a logarithmic axis, from -100 to 0 dB. Long windows separate low harmonics, and short ones show the attacks of high sounds.
- **`waiting_plugins`** names the plugin layers that are silent, or play an older sound, until the studio PC sends the new one.

The plugin tools need the studio PC, with its program connected, but no open page. `see_plugin_window` opens the window on that PC for a moment. `use_plugin_window` clicks and types in it with the real mouse of the PC, for example to choose a preset, and leaves it open until a call asks to close it. The PC lists the parameters of a fresh plugin, so the values inside a saved sound are only seen in the window.

## In the car

`/car` is a page for a phone that is connected to a car, in French. You press one button, speak, and hear a part of the film before and after the change, at the same loudness. The microphone is closed while you listen, because a car plays in mono with the quality of a phone call while its microphone is open. The page also has a test that shows what the car does.

It knows a few fixed commands by itself. For everything else it asks Claude, if the server has an `ANTHROPIC_API_KEY`. In the car Claude can't delete or replace tracks, patterns or notes, and every change is one edit of the history.

## Edits and history

An edit is a label and a list of operations that are done together or not at all:

```json
{ "do": "edit", "label": "Darker boom", "ops": [
  { "op": "set", "at": "boom/body/compressor/threshold_db", "value": -28 },
  { "op": "add", "to": "boom/inserts", "item": { "id": "dark", "type": "lowpass", "hz": 900 } }
] }
```

The operations are `set`, `unset`, `add`, `remove` and `move`, and they work at any depth. The engine checks each edit before it is kept. Any single edit can be undone without touching the later ones, unless they changed the same place. The project is `project.json`, and each edit is a line of `history.jsonl`. After a crash the server puts the two back in agreement.

## The library of instruments

All projects share the recordings of instruments, so that an orchestra is only kept once. A pack is a folder of `library/` in the data folder, with its WAV files, and one JSON file for each instrument that holds a [sampler](../engine/README.md#samplers) as it goes into a project. `index.json` lists them. An instrument that is put on a track is copied into the project, so later changes of the library don't change a finished film, and its recordings can't be removed while a project plays them.

`src/instruments/` turns other formats into that: SFZ files, SoundFonts (SF2, and SF3 where something can decode Ogg), and single recordings, which find their key by names like `Cello_A#2_mf_rr1.wav`. It runs in the page, which reads the files of the person and sends only the result. What a format says and the sampler can't do is told, not dropped in silence. Libraries of Kontakt (NKI) can't be read: their format is closed. They play in Kontakt itself, as a plugin of the studio PC.

## For the interface

All of it needs the login cookie, except on a server without a password.

| | |
| --- | --- |
| `GET /api/projects`, `POST /api/projects` | List, or create from `{id, project}` |
| `GET /api/projects/<id>` | The project and its last 200 edits |
| `GET /api/catalogue` | Every source, effect and modulator with its settings |
| `GET /api/projects/<id>/midi` | Export everything, or `?track=<address>` or `?pattern=<id>` |
| `POST /api/projects/<id>/midi` | Import (`?name=&at=<seconds>&own_tempo=1`), as new tracks or onto `&track=<address>` |
| `GET /api/projects/<id>/sound` | One drum pad, key or layer as a WAV file: `?at=<address>&pitch=60&velocity=0.8&seconds=2`. On Cloudflare the page calculates it |
| `GET /api/projects/<id>/waveform?at=<address>` | The peaks of a layer, 100 a second. On Cloudflare the page calculates them |
| `POST /api/projects/<id>/voice` | Ask Claude for something in the car: `{words, at, from, to, turns}`. It answers with `{say, edits, hear}` |
| `POST /api/projects/<id>/render` | Write a WAV file from `{from, to, stems, headphones}`, all optional. It answers with its address and measurements |
| `PUT /api/projects/<id>/recordings/<name>.wav`, `.../film/<name>.mp4` | Add a recording or a film (also MOV or WebM), which the project then calls `recordings/<name>.wav` |
| `GET /api/library`, `GET /api/library/<pack>/<instrument>` | The instruments, and one of them as a sampler |
| `PUT /api/library/<pack>/<sound>.wav`, then `POST /api/library/<pack>` | Add an instrument: first its recordings, then `{name, licence, url, instrument: {id, name, source}}` |
| `DELETE /api/library/<pack>/<instrument>` | Remove it, with the recordings that no other one uses |
| `GET` at the address of a recording or a film | Whether it has arrived: `{size, whole}` |
| `GET /files/<id>/<folder>/<name>`, `GET /files/library/<pack>/<name>` | Read a file of `recordings`, `film`, `renders`, `baked` or `plugins`, or of the library. Players can jump in it |
| `WS /live?project=<id>` | Play, edit and hear. The messages are described in `src/live.ts` |
| `WS /plugins` | For the program that plays plugins, with a key from the login of connectors. `src/plugins.ts` gives it its work, and `plugin-host/PROTOCOL.md` describes the messages |

A large file goes in parts, one after the other: `PUT ...?from=<bytes already sent>&size=<bytes of the whole file>`. Every part but the last has the same size, from 5 to 90 MB. After a cut, ask how much has arrived and go on from there.

`try` in the live connection is for knobs that are being turned: you hear the operations at once and nothing is kept. Send `edit` when the knob is released.

## How it is built

`src/notation.ts` reads and writes the short form of notes, `src/hearing.ts` measures a sound for Claude while it is rendered, `src/picture.ts` draws its spectrum, and `src/window.ts` puts the window of a plugin together.

`src/app.ts` answers the requests and knows nothing about the machine. What it needs from the machine is described in `src/store.ts`: a `Store` that keeps projects and files, and a `Sound` that runs the engine. On a computer these are `disk.ts` and `native.ts`, and `main.ts` puts them together. On Cloudflare they are `cloudflare/keep.ts` and `cloudflare/wasm.ts`, and `cloudflare/worker.ts` does.

## Tests

`npm run test:cloudflare` runs the Cloudflare version in Cloudflare's own runtime on this computer. It needs `engine/wasm/dist`.

`npm run check` checks the types. `OFFSCREEN_ENGINE=../build/offscreen npm test` runs the server with the real engine, a real Claude connector client and a real live connection.
