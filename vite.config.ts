import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { demoSockets } from './src/modules/demo/vite.mjs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES'), ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_MODELS_SERVICE'), ...local('RER_MODELS_KEY') } }

// `vite dev` serves only the folders the app is built from (and what they
// import, plus the public run site declaration its identity reads), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or local data. The first-run
// input is bundled into the Worker and must not be served as a browser asset.
const server = { fs: { allow: ['src', 'public', 'node_modules', 'deploy-site.json'], deny: ['**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer', '**/src/first-run.json'] } }

// Only the Worker may import the setup input. Keep its source off the HTTP
// listener and use the same private module for development and builds.
const firstRunPath = fileURLToPath(new URL('./src/first-run.json', import.meta.url))
const workerEntry = fileURLToPath(new URL('./src/server.ts', import.meta.url))
const firstRunModule = 'virtual:barrow-first-run'
const firstRunId = '\0' + firstRunModule
const privateFirstRun: Plugin = {
  name: 'barrow-private-first-run',
  enforce: 'pre',
  resolveId(id, importer) {
    if (this.environment.name === 'ssr' && id === firstRunModule && importer === workerEntry) return firstRunId
  },
  async load(id) {
    if (this.environment.name !== 'ssr' || id !== firstRunId) return
    this.addWatchFile(firstRunPath)
    return `export default JSON.parse(${JSON.stringify(await readFile(firstRunPath, 'utf8'))})`
  },
}

export default defineConfig(({ command, isPreview }) => ({ server, plugins: [privateFirstRun, demoSockets(), cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, ...(command === 'serve' && !isPreview ? { config: serve } : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}) }), tanstackStart(), react(), archiveOutputGuard()] }))
