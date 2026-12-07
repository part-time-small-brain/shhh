import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react'

export function appPath(): string {
  const appUrl: string | undefined = import.meta.env.VITE_APP_URL
  if (!appUrl) return '/app/'
  return window.location.origin === appUrl ? '/' : `${appUrl}/`
}

export function isAppPath(path: string): boolean {
  const app = appPath()
  return path === app || `${path}/` === app
}

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

const pathname = () => window.location.pathname

export const usePathname = () => useSyncExternalStore(subscribe, pathname, pathname)

function navigate(to: string) {
  if (to === pathname()) return
  window.history.pushState(null, '', to)
  window.scrollTo(0, 0)
  window.dispatchEvent(new Event('popstate'))
}

export function Link({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      onClick={(event) => {
        if (new URL(href, window.location.href).origin !== window.location.origin || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
      {...props}
    />
  )
}
