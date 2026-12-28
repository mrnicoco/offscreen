# The Offscreen interface

The studio in the browser. It shows a project of the [server](../server/README.md), lets you change everything in it, and plays it.

```sh
cd server && npm ci && npm start     # http://localhost:4300
cd ui && npm ci && npm run dev       # http://localhost:5173, passes the rest on to the server
```

`npm run check` checks the types and `npm test` runs the tests of everything that needs no browser. `npm run build` writes the files that the server hands out.

## How it is organised

| Folder in `src` | |
| --- | --- |
| `core` | The project, its edits, playing, time, shortcuts and drags. No React |
| `controls` | Knobs, faders, menus and other parts that every panel uses |
| `app` | The window around the panels, and the look |
| `timeline` | Tracks, clips and patterns over time, the loop and the zoom |
| `picture` | The film, its scenes, and what sounds can follow in it |
| `notes` | The note editor, the drum editor and the library of patterns |
| `sound` | Layers, effects, modulators, automation curves and the mixer |
