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
