import type { KnownSignatures } from '@shhh/core'

const KEY = 'shhh-signatures'

function saved(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
  }
}

export const knownSignatures: KnownSignatures = {
  has: (fingerprint) => saved().includes(fingerprint),
  add(fingerprint) {
    try {
      localStorage.setItem(KEY, JSON.stringify([...saved(), fingerprint]))
    } catch {}
  },
}
