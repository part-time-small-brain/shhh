import { useSyncExternalStore } from 'react'

const KEY = 'theme'
const listeners = new Set<() => void>()

function saved(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function restoreTheme() {
  const handed = window.location.hash.slice(1)
  if (handed === 'dark' || handed === 'light') {
    setTheme(handed)
    window.history.replaceState(null, '', window.location.pathname)
    return
  }
  const theme = saved()
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme
}

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)')

const isDark = () => {
  const { theme } = document.documentElement.dataset
  return theme ? theme === 'dark' : systemDark().matches
}

function subscribe(listener: () => void) {
  const system = systemDark()
  listeners.add(listener)
  system.addEventListener('change', listener)
  return () => {
    listeners.delete(listener)
    system.removeEventListener('change', listener)
  }
}

function setTheme(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(KEY, theme)
  } catch {}
  for (const listener of listeners) listener()
}

export function useDark(): [boolean, () => void] {
  const dark = useSyncExternalStore(subscribe, isDark, () => false)
  return [dark, () => setTheme(dark ? 'light' : 'dark')]
}

// each origin keeps its own localStorage, so the landing page hands the app its theme
export const themeHash = () => (document.documentElement.dataset.theme ? `#${document.documentElement.dataset.theme}` : '')
