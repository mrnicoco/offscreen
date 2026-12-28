# The Offscreen interface

The studio in the browser. It shows a project of the [server](../server/README.md), lets you change everything in it, and plays it.

```sh
cd server && npm ci && npm start     # http://localhost:4300
cd ui && npm ci && npm run dev       # http://localhost:5173, passes the rest on to the server
```

`npm run check` checks the types and `npm test` runs the tests of everything that needs no browser. `npm run build` writes the files that the server hands out. With the engine built as WebAssembly in `engine/wasm/dist`, the page can calculate the sound itself; add `&sound=browser` to the address to try that during development.

## How it is organised

| Folder in `src` | |
| --- | --- |
| `core` | The project, its edits, playing, time, shortcuts and drags. No React |
| `controls` | Knobs, faders, menus and other parts that every panel uses |
| `app` | The window around the panels, and the look |
| `timeline` | Tracks, clips and patterns over time, the loop and the zoom |
| `picture` | The film, its scenes, and what sounds can follow in it |
| `notes` | The note editor, the drum editor and the library of patterns |
| `live` | Playing the plugins of the studio PC at once: the direct line, the buffer that evens out the network, and MIDI keyboards |
| `sound` | Layers, effects, modulators, automation curves and the mixer |
| `sampler` | The library of instruments, how new ones come in, and the editor of a sampler |
| `mix` | The screen with the places of the sounds around the listener, and their movement |
| `talk` | The column at the right: comments and the history |
| `find` | The box that finds, sets and does anything by name |

## Rules that hold everywhere

- Every change is an edit with a label, made with `studio.edit()`. A drag is a `studio.gesture()`: any number of updates that are seen and heard at once, then one edit. So everything can be undone, and Claude sees the same history.
- `studio` in `core/studio.ts` holds the open project. `useStudio()` reads from it, and a component is only drawn again when what it reads has changed.
- Keys act on the panel under the mouse first. A panel gives its keys to `useKeys()`, and the list of all keys (press `?`) is made from that.
- What can be carried from one panel to another, such as a pattern or a point in the film, is in `core/drag.ts`.

## The tutorial

The film behind `?` is `public/tutorial/offscreen.mp4`, with its subtitles beside it. A new film needs its chapters in `app/Tutorial.tsx`, and must stay below 25 MB, which is the most that Cloudflare takes for one file.

## The look

- Offscreen is an instrument: calm surfaces, one yellow, and round things for all that can be turned. The mark in `app/Logo.tsx` is the O of the name, drawn as a knob that has left the screen. Below 40 pixels it goes without its scale.
- Colours are variables in `app/theme.css`, once for light and once for dark. `core/theme.ts` keeps the choice. What is drawn on a canvas reads them from the page, and the studio is made anew when the theme changes.
- Yellow (`--move`) is what is chosen and what moves by itself. It lies under dark text (`--on-move`) and is never a thin line or a text on white: `--move-line` and `--move-text` are for that. Red (`--alert`) is only for recording, clipping and mistakes.
- A track has one colour in the project, and `core/colour.ts` makes a pastel and a solid from it that stay easy to read. Music is blue, effects are coral and dialogue is green.
