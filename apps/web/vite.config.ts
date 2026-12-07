import { createReadStream } from 'node:fs'
import { cp, stat } from 'node:fs/promises'
import { findPackageJSON } from 'node:module'
import { dirname, extname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

const CONTENT_TYPES: Record<string, string> = { '.js': 'text/javascript', '.wasm': 'application/wasm' }
const RAILS_PACKAGE = pathToFileURL(join(import.meta.dirname, '../../packages/rails/package.json'))
const railsDependency = (name: string) => dirname(findPackageJSON(name, RAILS_PACKAGE)!)

function packageFiles(route: string, source: string): Plugin {
  return {
    name: `package-files-${route}`,
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const prefix = `${server.config.base}${route}/`
        const path = req.url?.split('?')[0]
        if (!path?.startsWith(prefix)) return next()
        const file = join(source, path.slice(prefix.length))
        if (!file.startsWith(source + sep)) return next()
        stat(file).then((found) => {
          if (!found.isFile()) return next()
          res.setHeader('Content-Type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream')
          res.setHeader('Content-Length', found.size)
          createReadStream(file).on('error', next).pipe(res)
        }, next)
      })
    },
    async writeBundle({ dir }) {
      if (dir) await cp(source, join(dir, route), { recursive: true })
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const appUrl = loadEnv(mode, import.meta.dirname, 'VITE_').VITE_APP_URL
  if (command === 'build' && !appUrl) throw new Error('set VITE_APP_URL to the app origin, e.g. https://app.shhh.markets')
  if (appUrl && (!URL.canParse(appUrl) || new URL(appUrl).origin !== appUrl)) throw new Error(`VITE_APP_URL must be an origin, no path or trailing slash: ${appUrl}`)
  return {
    plugins: [
      react(),
      nodePolyfills({ include: ['buffer', 'crypto', 'process', 'stream', 'util', 'events'] }),
      packageFiles('circuit2', join(railsDependency('privacycash'), 'circuit2')),
      packageFiles('nimbus', join(railsDependency('@umbra-privacy/nimbus-solana-web'), 'assets')),
    ],
  }
})
