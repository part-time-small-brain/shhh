import { lazy, Suspense } from 'react'
import { Landing } from './landing/Landing.tsx'
import { isAppPath, usePathname } from './router.tsx'

const App = lazy(() => import('./App.tsx').then((module) => ({ default: module.App })))

export function Root() {
  if (!isAppPath(usePathname())) return <Landing />
  return (
    <Suspense fallback={<div className="lanes mouth" role="status" aria-label="Loading the app" />}>
      <App />
    </Suspense>
  )
}
