import type { MouseEvent, ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { HERO } from './landing/copy.ts'

vi.mock('./App.tsx', () => ({ App: () => <p>trading app</p> }))
const { Root } = await import('./Root.tsx')
const { Link } = await import('./router.tsx')

function visit(pathname: string) {
  const pushed: string[] = []
  const window = Object.assign(new EventTarget(), {
    location: { pathname },
    history: {
      pushState: (_state: unknown, _title: string, to: string) => {
        pushed.push(to)
        window.location.pathname = to
      },
    },
    scrollTo: () => {},
  })
  vi.stubGlobal('window', window)
  return { window, pushed }
}

async function render() {
  renderToStaticMarkup(<Root />)
  await import('./App.tsx')
  await new Promise((resolve) => setTimeout(resolve))
  return renderToStaticMarkup(<Root />)
}

function click(href: string, event: Partial<MouseEvent> = {}) {
  const preventDefault = vi.fn()
  const link = Link({ href, children: 'Open app' }) as ReactElement<{ onClick(event: Partial<MouseEvent>): void }>
  link.props.onClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault, ...event })
  return preventDefault
}

describe('Root', () => {
  it.each(['/', '/docs', '/application', '/app/trade', '/APP', '/nope'])('renders the landing, never the app, at %s', async (path) => {
    visit(path)
    const html = await render()
    expect(html).toContain(HERO.title)
    expect(html).not.toContain('trading app')
  })

  it.each(['/app', '/app/'])('renders the app, not the landing, at %s', async (path) => {
    visit(path)
    const html = await render()
    expect(html).toContain('trading app')
    expect(html).not.toContain(HERO.title)
  })
})

describe('Link', () => {
  it('moves from the landing to the app without a page load and tells subscribers', async () => {
    const { window, pushed } = visit('/')
    const seen: string[] = []
    window.addEventListener('popstate', () => seen.push(window.location.pathname))
    expect(click('/app')).toHaveBeenCalled()
    expect(pushed).toEqual(['/app'])
    expect(seen).toEqual(['/app'])
    expect(await render()).toContain('trading app')
  })

  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])(
    'leaves %o clicks to the browser',
    (event) => {
      const { pushed } = visit('/')
      expect(click('/app', event)).not.toHaveBeenCalled()
      expect(pushed).toEqual([])
    },
  )

  it('adds no history entry for a link to the current page', () => {
    const { pushed } = visit('/app')
    click('/app')
    expect(pushed).toEqual([])
  })
})
