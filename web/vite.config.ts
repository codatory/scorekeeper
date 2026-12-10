import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

const backend = process.env.SCOREKEEPER_BACKEND ?? 'http://localhost:8080'
// The websocket target through URL parsing rather than a bare string replace:
// a bare host:port or a typo'd scheme would silently misproxy, while this fails
// loudly at config load.
const backendUrl = new URL(backend)
backendUrl.protocol = backendUrl.protocol === 'https:' ? 'wss:' : 'ws:'

// The Go binary embeds web/dist, and go:embed needs the directory to be
// non-empty even in a fresh clone where the frontend has never been built. Vite
// empties outDir on every build, so put the tracked seed file back afterwards.
const distDir = fileURLToPath(new URL('./dist', import.meta.url))
const keepEmbedSeed = {
  name: 'keep-embed-seed',
  closeBundle() {
    // recursive: a build that produced no outDir at all must still leave the
    // embed seed behind, not throw on the missing directory.
    mkdirSync(distDir, { recursive: true })
    writeFileSync(join(distDir, '.gitkeep'), '')
  },
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // A game night runs on a phone that may not be reopened for a month; the
      // new shell should simply be there next time, not behind a prompt.
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/*.png', 'manifest.webmanifest'],
      manifest: {
        name: 'Scorekeeper — Game Night Scoreboard',
        short_name: 'Scorekeeper',
        description:
          'Offline-first, real-time scoreboard for game nights: Oh Hell, round ledgers, live counters and category tallies, synced across every phone at the table.',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#FBF8F1',
        theme_color: '#FBF8F1',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The whole shell plus every icon has to be in the cache: on a cruise-ship
        // connection the first load after install is the only chance to fetch.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        navigateFallback: '/index.html',
        // The API and the socket must never be answered from the cache.
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
    keepEmbedSeed,
  ],
  server: {
    proxy: {
      '/api': backend,
      '/ws': { target: backendUrl.toString(), ws: true },
    },
  },
  test: {
    // shortcut: node is enough while no test touches the DOM; add jsdom as a
    // devDependency and switch this to 'jsdom' with the first component render.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
