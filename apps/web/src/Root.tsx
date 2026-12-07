import { lazy, Suspense } from 'react'
import { Landing } from './landing/Landing.tsx'
import { Welcome } from './landing/Welcome.tsx'
import { isAppPath, usePathname } from './router.tsx'
import { useDark } from './theme.ts'

const App = lazy(() => import('./App.tsx').then((module) => ({ default: module.App })))

export function Root() {
  const [dark] = useDark()
  if (!isAppPath(usePathname())) return <Landing />
  return (
    <Suspense
      fallback={
        <Welcome dark={dark}>
          <p role="status">Loading the app…</p>
        </Welcome>
      }
    >
      <App />
    </Suspense>
  )
}
