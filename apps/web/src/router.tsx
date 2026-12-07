import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react'

export const APP_PATH = '/app'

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
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(href)
      }}
      {...props}
    />
  )
}
