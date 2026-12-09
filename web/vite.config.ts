import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const backend = process.env.SCOREKEEPER_BACKEND ?? 'http://localhost:8080'

// The Go binary embeds web/dist, and go:embed needs the directory to be
// non-empty even in a fresh clone where the frontend has never been built. Vite
// empties outDir on every build, so put the tracked seed file back afterwards.
const distDir = fileURLToPath(new URL('./dist', import.meta.url))
const keepEmbedSeed = {
  name: 'keep-embed-seed',
  closeBundle() {
    writeFileSync(`${distDir}/.gitkeep`, '')
  },
}

export default defineConfig({
  plugins: [react(), keepEmbedSeed],
  server: {
    proxy: {
      '/api': backend,
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
