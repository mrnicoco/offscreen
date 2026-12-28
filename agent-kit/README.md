# Skills for agents that use Offscreen

A plugin for Claude with four skills. They teach an agent to work in the studio through its MCP connector, which it needs to be connected to (see "Connect Claude" in [server/README.md](../server/README.md)). The plugin holds no address and no key.

| Skill | For |
| --- | --- |
| `offscreen-studio` | Every task: reading, safe edits, renders, plugins, and what can be claimed without hearing |
| `offscreen-compose` | Music, with 15 instruments that are ready to add |
| `offscreen-sound-effects` | Sound design on the picture, with 9 effects |
| `offscreen-mix` | Finding and correcting problems by measurement |

They use all the commands of the server, above all `copy_project`, `write_pattern`, `read_pattern` and `measure_tracks`. With an older server they fall back on the others.

## Install

In Claude Code:

```sh
claude plugin marketplace add mrnicoco/offscreen
claude plugin install offscreen@offscreen
```

In the Claude app, upload a ZIP file of this folder as a plugin: `cd agent-kit && zip -r ../offscreen.plugin .`.

## Change it

`server/test/agent-kit.test.ts` plays every instrument and effect with the real engine and checks its level. Run it after a change of the two JSON files, which hold one entry on each line so that an agent can read just one.
