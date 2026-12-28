import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// While developing, `npm run dev` shows the interface and passes everything else on to the Offscreen server.
const server = process.env.OFFSCREEN_URL ?? 'http://localhost:4300'

export default defineConfig({
  plugins: [react()],
  resolve: {
    // The server's address.ts is used here too, so that an edit does the same thing on both sides.
    alias: { 'node:util': fileURLToPath(new URL('src/core/same.ts', import.meta.url)) },
  },
  server: { proxy: { '/api': server, '/files': server, '/live': { target: server.replace(/^http/, 'ws'), ws: true } } },
})
