import { lazy, Suspense } from 'react'
import { Landing } from './landing/Landing.tsx'
import { isAppPath, usePathname } from './router.tsx'

const App = lazy(() => import('./App.tsx').then((module) => ({ default: module.App })))

export function Root() {
  if (!isAppPath(usePathname())) return <Landing />
  return (
    <Suspense
      fallback={
        <p>Loading the app…</p>
      }
    >
      <App />
    </Suspense>
  )
}
