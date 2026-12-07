import { lazy, Suspense } from 'react'
import { Landing } from './landing/Landing.tsx'
import { APP_PATH, usePathname } from './router.tsx'

const App = lazy(() => import('./App.tsx').then((module) => ({ default: module.App })))

export function Root() {
  const path = usePathname()
  if (path !== APP_PATH && path !== `${APP_PATH}/`) return <Landing />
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
