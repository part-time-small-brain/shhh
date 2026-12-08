import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react'

// a refresh or Disconnect, which must not replay the way in from the landing page
export const isReload = () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'

export function appPath(): string {
  const appUrl: string | undefined = import.meta.env.VITE_APP_URL
  if (!appUrl) return '/app/'
  return window.location.origin === appUrl ? '/' : `${appUrl}/`
}

export const SCREENS = { trade: 'Trade', predict: 'Predict', portfolio: 'Portfolio' } as const
export type Screen = (typeof SCREENS)[keyof typeof SCREENS]

export function appScreen(path: string): Screen | undefined {
  const app = appPath()
  if (path === app || `${path}/` === app) return 'Trade'
  if (!path.startsWith(app)) return undefined
  const slug = path.slice(app.length).replace(/\/$/, '')
  return Object.hasOwn(SCREENS, slug) ? SCREENS[slug as keyof typeof SCREENS] : undefined
}

export const isAppPath = (path: string) => appScreen(path) !== undefined

export const screenPath = (screen: Screen) => `${appPath()}${screen.toLowerCase()}`

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

const pathname = () => window.location.pathname

export const usePathname = () => useSyncExternalStore(subscribe, pathname, pathname)

export function navigate(to: string) {
  if (new URL(to, window.location.href).origin !== window.location.origin) return window.location.assign(to)
  if (to === pathname()) return
  window.history.pushState(null, '', to)
  window.scrollTo(0, 0)
  window.dispatchEvent(new Event('popstate'))
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; onFollow?: () => void }

export function Link({ href, onFollow, ...props }: LinkProps) {
  return (
    <a
      href={href}
      onClick={(event) => {
        const elsewhere = new URL(href, window.location.href).origin !== window.location.origin
        if ((elsewhere && !onFollow) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if (onFollow) onFollow()
        else navigate(href)
      }}
      {...props}
    />
  )
}
