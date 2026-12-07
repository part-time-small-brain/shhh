import { lazy, Suspense } from 'react'
import { Landing } from './landing/Landing.tsx'
import { appPath, usePathname } from './router.tsx'

const App = lazy(() => import('./App.tsx').then((module) => ({ default: module.App })))

export function Root() {
  const path = usePathname()
  const app = appPath()
  if (path !== app && `${path}/` !== app) return <Landing />
  return (
    <Suspense
      fallback={
        <main>
          <p className="hint">Loading the app…</p>
        </main>
      }
    >
      <App />
    </Suspense>
  )
}
