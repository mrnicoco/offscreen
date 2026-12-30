# Offscreen

[![engine](https://github.com/mrnicoco/offscreen/actions/workflows/engine.yml/badge.svg?branch=main)](https://github.com/mrnicoco/offscreen/actions/workflows/engine.yml)
[![server](https://github.com/mrnicoco/offscreen/actions/workflows/server.yml/badge.svg?branch=main)](https://github.com/mrnicoco/offscreen/actions/workflows/server.yml)
[![ui](https://github.com/mrnicoco/offscreen/actions/workflows/ui.yml/badge.svg?branch=main)](https://github.com/mrnicoco/offscreen/actions/workflows/ui.yml)
[![cloudflare](https://github.com/mrnicoco/offscreen/actions/workflows/cloudflare.yml/badge.svg?branch=main)](https://github.com/mrnicoco/offscreen/actions/workflows/cloudflare.yml)

An audio studio for film music and sound effects. You edit a project by hand in the browser, and Claude edits the same project through MCP. Both see each change at once, in one history where any edit can be undone.

It is made for one person and their films: you run your own copy, on Cloudflare, on a server or on your computer, behind one password.

[What it does](#what-it-does) · [Try it](#try-it-on-your-computer) · [Put it online](#put-it-online) · [Connect Claude](#connect-claude) · [How it works](#how-it-works) · [Development](#development)

## What it does

- **Follows the picture.** Load a film, mark its scenes and cues, and let its movement or light drive any setting of a sound.
- **Builds sounds in layers.** Synths, tones, noise, recordings and drum pads hold each other at any depth, with effects on each of them: equaliser, filters, compressor, limiter, saturator, echo, reverb and width.
- **Moves everything.** Every setting can have an automation curve, LFOs, envelopes, or follow how loud another track is.
- **Places sounds around you.** Each track has a direction, a height and a distance, and can move. A screen for the mix shows them around you and around the picture. One project gives the stereo mix and a version for headphones.
- **Writes music.** Patterns, a note editor, a drum editor, tempo and time signatures, and MIDI files in and out.
- **Plays recorded instruments.** A sampler with groups, velocity layers, takes in turn, keys that switch ways to play, loops, legato and time stretching. It reads SFZ files, SoundFonts and recordings of your own, and the free orchestra VSCO 2 is one click away.
- **Plays your VST 3 plugins.** A small Windows program plays the plugins of your PC for the studio. The sound is kept in the project, so it still plays when the PC is off.
- **Works with Claude.** Claude reads and edits projects, renders them, and measures loudness, pitch, harmonics and spectrum. It can't hear, so the last word stays with your ears.
- **Gives the same sound each time.** The same build and project give the same samples, whatever the number of processor cores.

Not there yet: files for surround loudspeakers or Dolby Atmos, and libraries of Kontakt outside Kontakt.

## Try it on your computer

You need Node 22.18 or later, CMake 3.20 or later and a C++20 compiler.

```sh
git clone https://github.com/mrnicoco/offscreen && cd offscreen
cmake -S engine -B build && cmake --build build -j --target offscreen   # the engine
(cd ui && npm ci && npm run build)                                      # the interface
cd server && npm ci && npm start                                        # the studio
```

Open http://localhost:4300. Without a password, the server only accepts to run for its own computer. Projects are kept in `projects/`.

To start from an example, click "Open a project file" and choose [`engine/examples/orbit-ring.json`](engine/examples/orbit-ring.json). Press `?` in an open project for all keys and gestures.

The engine also works alone, from a project file to a WAV file. From the main folder:

```sh
build/offscreen render engine/examples/orbit-ring.json ring.wav --stems stems
```

## Put it online

Claude can only reach the studio at a public address with HTTPS. There are two ways:

| | How | Good to know |
| --- | --- | --- |
| **Cloudflare** | Fork the repository, turn on its Actions, add the secrets `CLOUDFLARE_TOKEN` and `OFFSCREEN_PASSWORD`, and run the `cloudflare` workflow. After that, each change of `main` goes online by itself | Fits in the free plan. The page calculates the sound |
| **Your server** | Write `.env`, then `docker compose up -d --build` | Needs a domain, and ports 80 and 443. The server calculates the sound |

The [server guide](server/README.md) has the details: the rights of the token, the limits of the free plan, and all variables.

## Connect Claude

In Claude, add a custom connector with the address `https://<your domain>/mcp`, and type the password of your studio in the page that opens. In Claude Code:

```sh
claude mcp add --transport http offscreen https://<your domain>/mcp
```

Then ask for what you want to hear, for example "make the boom darker when the door closes, and tell me how loud the scene is".

| Claude can | With |
| --- | --- |
| Find, create and copy projects | `list_projects`, `create_project`, `copy_project`, `read_project` |
| Learn how a project is written | `read_format`, `read_catalogue` |
| Edit, and go back | `edit_project`, `read_history`, `undo_edit`, `restore_version` |
| Write and exchange notes | `write_pattern`, `read_pattern`, `import_midi`, `export_midi` |
| Render and measure | `render`, `measure_tracks` |
| Play recorded instruments | `list_instruments`, `add_instrument` |
| Use the plugins of your PC | `list_plugins`, `read_plugin_parameters`, `see_plugin_window`, `use_plugin_window` |

The skills in [`agent-kit/`](agent-kit/README.md) teach Claude to compose, design sound effects and mix with these commands. In Claude Code:

```sh
claude plugin marketplace add mrnicoco/offscreen && claude plugin install offscreen@offscreen
```

## Use your VST 3 plugins

In the studio, click "Studio PC" in the top bar and download the program for Windows, or take it [from GitHub](https://github.com/mrnicoco/offscreen/releases/tag/plugin-program). It needs 64-bit Windows 10 or 11, and it only calls out to your server: nothing on your network is opened. The [plugin guide](plugin-host/README.md) explains the installation.

## How it works

```mermaid
flowchart LR
  you([You]) --> ui["<b>ui</b><br>the studio in the browser"]
  claude([Claude]) -- MCP --> server
  ui <-- "edits, live" --> server["<b>server</b><br>projects, history, login"]
  server --> engine["<b>engine</b><br>project file to sound"]
  ui -. "on Cloudflare, in the page" .-> engine
  pc["<b>plugin-host</b><br>VST 3 plugins on a Windows PC"] <-- "notes, sound" --> server
```

A project is one JSON file, and every part of it has an address, such as `boom/body/compressor/threshold_db`. An edit is a list of changes to such addresses. The engine checks each edit before it is kept, whether it comes from you or from Claude.

| Folder | What it is | Written in |
| --- | --- | --- |
| [`engine/`](engine/README.md) | Calculates the sound of a project file, as a program or as WebAssembly. Its guide describes the project format | C++20 |
| [`server/`](server/README.md) | Keeps the projects and their history, and answers the browser, Claude and the plugin program | TypeScript, on Node or Cloudflare Workers |
| [`agent-kit/`](agent-kit/README.md) | The skills for Claude, with instruments and effects that are ready to add | Markdown, JSON |
| [`ui/`](ui/README.md) | The studio in the browser: timeline, film, notes, sound, mixer | TypeScript, React |
| [`plugin-host/`](plugin-host/README.md) | Plays the VST 3 plugins of a Windows PC. Its messages are in [`PROTOCOL.md`](plugin-host/PROTOCOL.md) | C++20 |

## Development

Run the server as above, and the interface with `npm run dev` in `ui/`. It opens at http://localhost:5173 and shows your changes at once.

| Tests of | Command, from the main folder |
| --- | --- |
| The engine | `cmake --build build -j && ctest --test-dir build --output-on-failure` |
| The server | `cd server && npm run check && OFFSCREEN_ENGINE=../build/offscreen npm test` |
| The interface | `cd ui && npm run check && npm test` |

The guides of [`engine/`](engine/README.md#in-a-web-page), [`server/`](server/README.md#tests) and [`plugin-host/`](plugin-host/README.md#build-and-test) explain the tests of the WebAssembly engine, the Cloudflare version and the plugin program. GitHub runs all of them on pull requests, those of the plugin program only when it changes.

## Licence

Offscreen is free software under the [GNU Affero General Public License, version 3](LICENSE). Whoever changes it and passes it on, or lets others use it over a network, has to offer them the changed source under the same licence.

The filters that place sounds around the head come from the [Open Binaural Renderer](https://github.com/google/obr) of Google, under [its own licence](engine/licenses/open-binaural-renderer.txt).

VST is a registered trademark of Steinberg Media Technologies GmbH.
