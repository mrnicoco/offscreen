# VST plugins

The plugins run on the person's Windows PC. It plays the notes ahead of time and sends back a recording, a bake. So a project also plays while the PC is off, but a change of the notes or of the plugin needs the PC.

## Add one

1. `list_plugins` with a `search`. If it is not connected, ask the person to start the plugin program on the PC, and go on with other work.
2. Add a track with a `plugin` source. `plugin` is the class from the list. An instrument comes first, and its effects behind it.
3. A new plugin plays its default sound. Choose a preset in its window with `use_plugin_window`: see the window, click into the search, type, look at the list, then double-click a name. The sound is saved as `state`. If you can't find a fitting one, ask the person to choose it in the window of the plugin, in Offscreen.
4. To use a sound that the person has saved, copy the whole plugin with its `state` to another track of the same project. The file stays in the folder of its project, so for another project start from `copy_project`.
5. Render the track alone. `waiting_plugins` says whether the bake is there: `missing` is silent and `old` is the sound from before.

## Change its sound

- `read_plugin_parameters` with a `search` or `group` gives the `number` of each parameter and how its values read. Values go from 0 to 1.
- Set one with the address `<track>/source/<plugin id>/parameters/<number>`. It can have a curve and modulators.
- `see_plugin_window` shows what a saved sound is set to. It opens a window on the screen of the PC for a moment.
- `use_plugin_window` clicks, drags and types there, for what is not a parameter. It moves the real mouse of the PC, so tell the person before a long session, and set `close` with the last steps.
- Check that `state` is in the project after a preset is chosen. If not, the sound was still loading: call `use_plugin_window` again with a `wait`.

## Check the first notes

- **Level:** plugins often play much quieter or louder than the built-in synths. Set `level_db` by measurement.
- **Octave:** render one long note with `analysis`. `cents_from_written` near -1200 or 1200 can mean that the plugin plays another octave. Look at the spectrogram too: some sounds have a layer an octave below, and the analysis names that one.
- **Range and keys:** libraries use low keys to change the playing style, and are silent outside their range.
- **Tail:** `tail_s` is how long the sound may ring after the last note. If notes blur, shorten them with `gate` in `write_pattern`.
