# Offscreen

An audio studio for film music and sound effects. It runs on Cloudflare or on a server and is edited by hand in a browser or by Claude through MCP.

- `engine/` calculates the sound of a project file.
- `agent-kit/` is a plugin with skills for Claude: composing, sound effects and mixing in Offscreen.
- `server/` keeps the projects and their history, and lets the browser and Claude play and edit them.
