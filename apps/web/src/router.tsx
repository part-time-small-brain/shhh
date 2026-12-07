import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react'

export function appPath(): string {
  const appUrl: string | undefined = import.meta.env.VITE_APP_URL
  if (!appUrl) return '/app/'
  if (!URL.canParse(appUrl) || new URL(appUrl).origin !== appUrl) throw new Error('VITE_APP_URL must be an origin: no path, no trailing slash')
  return window.location.origin === appUrl ? '/' : `${appUrl}/`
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
        if (!href.startsWith('/') || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
      {...props}
    />
  )
}
