# The plugin program

It plays the VST 3 plugins of a Windows computer for Offscreen. The server sends it the notes, and it sends back the sound, which the project keeps. So the plugins only have to be reachable while you change them.

## Install

1. In the Studio, click "Studio PC" in the top bar, then "Download the program for Windows". [It is on GitHub too](https://github.com/mrnicoco/offscreen/releases/download/plugin-program/offscreen-plugins-setup.exe). Start it. It installs the program for you alone, without administrator rights. It needs 64-bit Windows 10 or 11. It is not signed, so Windows asks once: choose "More info", then "Run anyway".
2. Type the address of your server, and the password in the page that opens.

It keeps itself up to date. Every six hours it looks at [the release on GitHub](https://github.com/mrnicoco/offscreen/releases/tag/plugin-program), and installs a newer version once nothing has played for five minutes and no window of a plugin is open. If the new version does not start, the one before comes back. "Update the program now" in the Studio, under "Studio PC", does not wait for the five minutes. "Update automatically" in the window of the program turns it off.

A program from before the installer can't do that: download the installer once and start it. It replaces the old one, and keeps the login and the list of plugins. To remove the program, use "Installed apps" in the settings of Windows.

It then stays beside the clock and connects by itself. It only calls out to the server. Nothing on the home network is opened, except while somebody plays live. The first search opens every plugin once, so it can take some minutes, and some plugins may ask for their licence. The window of the program and the icon beside the clock show how far it is, and which plugin is being checked.

Whatever you change in the window of a plugin is saved in the project: a knob when you let go of it, and a preset at the latest when you go to another window. It comes back with the project.

The windows also open in the browser, on another computer than this one. There you can use the mouse, the wheel and the keys as if you sat here. Meanwhile the mouse of this PC moves by itself, and the window stays above the others. The hand only reaches the windows of the plugin, and not the rest of the PC. The PC must be unlocked.

You can also play a plugin live from another computer in the same network, with a MIDI keyboard there: "Play live" in the Notes tab of the Studio. The keys and the sound go directly between the two computers. Windows may ask whether this program may use the network: allow it for private networks. A cable gives the shortest delay. On Wi-Fi, the Studio holds back a little more sound, as much as the network needs. The first time a large instrument is loaded, wait until it has read its samples.

A PC that sleeps can't play plugins. Under "Keep this PC awake", choose how long this program holds it: while it is used, until 2 or 8 hours after the last use, or as long as it is connected. At first it is off, and Windows decides. Whatever you choose:

- The screen still turns off and locks as you set it in Windows, and you can still send the PC to sleep or close the lid.
- On battery, the PC sleeps as usual, unless you allow it. Even then, it may sleep once 20 % are left or the battery saver is on. Some laptops sleep on battery anyway, because Windows ends the request after 5 minutes.
- If the server is out of reach for 30 minutes, the PC may sleep.
- When the program ends, nothing holds the PC awake any more.

The window says whether the PC is held awake now, and why not. A right click on the icon has "Let this PC sleep again". `powercfg /requests`, as an administrator, shows it too.

The window also lists what happens: what the server asks for, which plugins load and how long they take, and every problem. "Open the log" shows all of it, as a file that can be sent to somebody. It holds the names of plugins and projects and the address of the server, but no password.

Only 64-bit VST 3 plugins are found, in the usual folder (`C:\Program Files\Common Files\VST3`). Its own files are in `%LOCALAPPDATA%\Offscreen Plugins`.

## How it works

- `host.cpp` keeps the connection, and one process for each layer. `PROTOCOL.md` describes the messages.
- `worker.cpp` is that process. It plays beside the window of the plugin, and if the plugin crashes, only this process ends.
- `player.cpp` turns a job into notes and movements, in blocks of 256 samples. From the start, the sound is always the same if the plugin allows it. From the middle, the plugins first play the two seconds before.
- `live.cpp` plays for somebody at a keyboard elsewhere, in blocks of 128 samples, and holds the direct line to the page.
- `remote.cpp` shows a window to a page, and `screen_win.cpp` takes its pictures and moves the mouse.
- `update.cpp` gets a newer version, and `update_win.cpp` has it installed and brings the old one back if needed.
- `awake.cpp` decides whether the PC may sleep.
- `scan.cpp` opens each file in a process of its own, for a minute at most without an answer.

For a drum plugin with several outputs, only the first pair is used. Plugins play one at a time per layer, 32-bit and VST 2 plugins are left out, and the time signature is always 4/4.

## Build and test

```sh
cmake -S plugin-host -B build -DOFFSCREEN_TEST_PLUGINS=ON && cmake --build build
build/tests/host_tests build/plugins                                          # needs OFFSCREEN_PLUGINS_PATH=build/plugins
node plugin-host/tests/server_test.mjs build/offscreen-plugins build/plugins  # after "npm ci" in server/
build/tests/tour <folder>                                                     # plays every installed plugin
```

[Inno Setup](https://jrsoftware.org/isinfo.php) makes the installer from `installer/offscreen.iss`, and `tests/installer_test.ps1` tries it. `tests/update_test.ps1` lets the program update itself.

It also builds on Linux, for the tests, but without windows. It uses Steinberg's VST 3 SDK (MIT licence), curl, JSON for Modern C++, and for the direct line libdatachannel and libjuice (MPL 2.0), usrsctp, plog and Mbed TLS. VST is a registered trademark of Steinberg Media Technologies GmbH.
