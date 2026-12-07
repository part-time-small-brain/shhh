import { readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(import.meta.dirname, '..')
const STATIC_IMPORT = /^(?:import|export)\s(?!type\s)(?:[^'"]*?\sfrom\s)?['"]([^'"]+)['"]/gm

function staticImports(module: string, found = new Set<string>()): Set<string> {
  if (found.has(module)) return found
  found.add(module)
  if (!module.startsWith('/')) return found
  for (const [, specifier = ''] of readFileSync(module, 'utf8').matchAll(STATIC_IMPORT)) {
    staticImports(specifier.startsWith('.') ? join(dirname(module), specifier) : specifier, found)
  }
  return found
}

const landingFiles = () => [join(SRC, '../index.html'), ...[...staticImports(join(SRC, 'main.tsx'))].filter((module) => module.startsWith('/'))]

describe('the landing bundle', () => {
  it('statically imports no app, rail, wallet or Solana code: those load only with the app', () => {
    const modules = [...staticImports(join(SRC, 'main.tsx'))].map((module) => (module.startsWith('/') ? relative(SRC, module) : module))
    expect(modules.sort()).toEqual([
      '@fontsource-variable/archivo/wght.css',
      'Root.tsx',
      'landing/Landing.tsx',
      'landing/Scene.tsx',
      'landing/Welcome.tsx',
      'landing/copy.ts',
      'landing/draw.ts',
      'landing/landing.css',
      'landing/payments.ts',
      'landing/portrait.ts',
      'landing/welcome.css',
      'main.tsx',
      'react',
      'react-dom/client',
      'router.tsx',
      'theme.css',
      'theme.ts',
    ])
  })

  it('names no host but our docs in index.html or any module it loads, so / makes no third-party request', () => {
    for (const file of landingFiles()) expect(readFileSync(file, 'utf8'), file).not.toMatch(/\/\/(?!docs\.shhh\.markets\b)[a-z0-9-]+\.[a-z]/i)
  })

  it('names no venue, rail, screening or infrastructure partner', () => {
    for (const file of landingFiles()) expect(readFileSync(file, 'utf8'), file).not.toMatch(/phoenix|\bworld\b|privacy ?cash|cloak|umbra|nimbus|magicblock|jupiter|dflow|kora|helius|\brange\b|cipherowl/i)
  })
})
