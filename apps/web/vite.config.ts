import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

const CIRCUIT_FILES = ['transaction2.wasm', 'transaction2.zkey']

function privacyCashCircuits(): Plugin {
  const rails = createRequire(join(import.meta.dirname, '../../packages/rails/package.json'))
  const circuits = join(dirname(rails.resolve('privacycash')), '..', 'circuit2')
  return {
    name: 'privacy-cash-circuits',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const file = CIRCUIT_FILES.find((name) => req.url === `/circuit2/${name}`)
        if (!file) return next()
        const { createReadStream } = await import('node:fs')
        createReadStream(join(circuits, file)).pipe(res)
      })
    },
    async writeBundle({ dir }) {
      if (!dir) return
      await mkdir(join(dir, 'circuit2'), { recursive: true })
      for (const file of CIRCUIT_FILES) await copyFile(join(circuits, file), join(dir, 'circuit2', file))
    },
  }
}

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ['buffer', 'crypto', 'process', 'stream', 'util', 'events'] }), privacyCashCircuits()],
})
