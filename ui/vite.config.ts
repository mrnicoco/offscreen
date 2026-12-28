import react from '@vitejs/plugin-react'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// While developing, `npm run dev` shows the interface and passes everything else on to the Offscreen server.
const server = process.env.OFFSCREEN_URL ?? 'http://localhost:4300'
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// The engine for the browser is only there after engine/wasm/build.sh. Without it, the sound comes from the server.
const engine = existsSync(here('../engine/wasm/dist/offscreen.js')) ? [] : [{ find: /^.*\/dist\/offscreen\.js$/, replacement: here('src/core/noEngine.js') }]

export default defineConfig({
  plugins: [react()],
  resolve: { alias: engine },
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0, rolldownOptions: { input: [here('index.html'), here('car.html')] } },  // the part that feeds the speakers has to be a file
  server: { fs: { allow: ['..'] }, proxy: { '/api': server, '/files': server, '/live': { target: server.replace(/^http/, 'ws'), ws: true } } },
})
