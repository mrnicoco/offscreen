---
name: offscreen-studio
description: How to work in the Offscreen audio studio through its MCP connector. Use it for any task on an Offscreen project, before the first edit or render, and for its VST plugins, history and errors. The tools are read_project, edit_project, render and others.
---

# Working in Offscreen

Offscreen makes soundtracks and sound effects for films. You edit a project document, the engine turns it into sound, and the person may have the same project open and hear every edit at once.

For the work itself, also use `offscreen-compose` (music), `offscreen-sound-effects` (sound design) or `offscreen-mix` (balance and checks).

## Start

1. `list_projects`, then `read_project` for the outline. Read a part by its address when you need its details, not the whole project.
2. `read_history`: see what the person changed by hand ("You"). Keep those choices unless they ask otherwise.
3. `read_format` once per conversation before the first edit. `read_catalogue` with a `section` for the ranges of settings.

## Edit

- Put changes that belong together in one `edit_project` call. It does all of them or none, and the person can undo them as one step. Say in `label` what it does for the sound, in the language of the person.
- To change one value, `set` its address. This keeps the curve and modulators of a setting. Setting a whole track or source again loses everything that you leave out.
- Give each new item an `id` that says what it is. Addresses are made of ids.
- Before a large change to something the person likes, use `copy_project` and work in the copy, so that they can compare. For a small change, the history is enough.
- To listen to one part, use `render` with `track`. Don't use `solo` or `mute` for it: that is an edit, and the person hears it.
- `undo_edit` takes back one of your edits. Ask before `restore_version` or `force`, because they can take back edits of the person.
- An error names the address and the allowed values. Correct that and send the edit again. Nothing was changed.

## Render and measure

- Send one render at a time. Several at once can fail on Cloudflare.
- Cloudflare sometimes stops a render. The studio then starts it again by itself, so a long one can take a minute or two. If the answer says that every try was stopped, wait a minute and render again, or render a shorter part.
- `track` is heard without the sends and without the master. To judge the reverb, render its bus.
- `headphones` puts every track at its place around the head. Without it you get the stereo mix, where places change nothing.
- `waiting_plugins` in an answer means that the studio PC has not sent that sound yet. It is not silence. Wait a minute and render again.
- If a render fails with "Something went wrong in the server", try once more with a shorter part. Then tell the person.

## What you can and can't say

You never hear anything. Measurements tell loudness, pitch, spectrum and timing, not beauty or emotion.

- Say what you measured, and what you concluded from it. Never write that something "sounds good".
- Give the person the `listen` link of the final render, and one to three precise things to listen for.
- If you compare versions, give both links at a similar loudness. The louder one always seems better.

## If a tool is missing

An older server doesn't have the newer tools. Do the same with the others:

| Missing | Instead |
| --- | --- |
| `copy_project` | `create_project`, then add the patterns and tracks in one edit. Recordings and plugin sounds stay in the first project, so tell the person |
| `write_pattern`, `read_pattern` | `edit_project` with `notes` as objects, and `read_project` with the address of the pattern |
| `measure_tracks` | `render` with `track`, `from` and `to`, one after the other |

## Plugins of the studio PC

Read [references/plugins.md](references/plugins.md) before you add or change a VST plugin.
