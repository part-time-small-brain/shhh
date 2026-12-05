import { createReadStream } from 'node:fs'
import { copyFile, mkdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

const CIRCUIT_FILES: Record<string, string> = {
  'transaction2.wasm': 'application/wasm',
  'transaction2.zkey': 'application/octet-stream',
}

function privacyCashCircuits(): Plugin {
  const rails = createRequire(join(import.meta.dirname, '../../packages/rails/package.json'))
  const circuits = join(dirname(rails.resolve('privacycash')), '..', 'circuit2')
  return {
    name: 'privacy-cash-circuits',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0]
        const file = Object.keys(CIRCUIT_FILES).find((name) => path === `${server.config.base}circuit2/${name}`)
        if (!file) return next()
        const source = join(circuits, file)
        stat(source).then(({ size }) => {
          res.setHeader('Content-Type', CIRCUIT_FILES[file]!)
          res.setHeader('Content-Length', size)
          createReadStream(source).on('error', next).pipe(res)
        }, next)
      })
    },
    async writeBundle({ dir }) {
      if (!dir) return
      await mkdir(join(dir, 'circuit2'), { recursive: true })
      for (const file of Object.keys(CIRCUIT_FILES)) await copyFile(join(circuits, file), join(dir, 'circuit2', file))
    },
  }
}

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ['buffer', 'crypto', 'process', 'stream', 'util', 'events'] }), privacyCashCircuits()],
})
