import { useEffect, useState } from 'react'
import { appPath, Link, navigate } from '../router.tsx'
import { themeHash, useDark } from '../theme.ts'
import { CUSTODY, DOCS_URL, HERO, PUBLIC, REGIONS } from './copy.ts'
import { Scene } from './Scene.tsx'
import { Welcome } from './Welcome.tsx'
import './landing.css'

const STUCK_MS = 12_000

const OpenApp = ({ onFollow }: { onFollow: () => void }) => (
  <Link href={appPath()} className="cta" onFollow={onFollow}>
    Open app
  </Link>
)

export function Landing() {
  const [dark, switchTheme] = useDark()
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    const comeBack = (event: PageTransitionEvent) => event.persisted && setLeaving(false)
    window.addEventListener('pageshow', comeBack)
    return () => window.removeEventListener('pageshow', comeBack)
  }, [])
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setLeaving(false), STUCK_MS)
    return () => clearTimeout(timer)
  }, [leaving])

  return (
    <div className="landing">
      <link rel="prefetch" href={appPath()} />
      {leaving && (
        <>
          <div className="lanes mouth" />
          <Welcome dark={dark} startsInside={false} goesInside onInside={() => navigate(appPath().startsWith('http') ? appPath() + themeHash() : appPath())} />
        </>
      )}
      <header>
        <span className="brand">shhh.markets</span>
        <nav aria-label="Main">
          <a href={DOCS_URL}>Docs</a>
          <button type="button" onClick={switchTheme}>
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
        </nav>
      </header>
      <main>
        <Scene dark={dark}>
          <h1>{HERO.title}</h1>
          <p>{HERO.lede}</p>
          <OpenApp onFollow={() => setLeaving(true)} />
          <p className="small">{HERO.status}</p>
        </Scene>

        <section className="night">
          <div className="split">
            <h2>What people can still see.</h2>
            <dl>
              {PUBLIC.map(({ what, note }) => (
                <div key={what}>
                  <dt>{what}</dt>
                  <dd>{note}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section>
          <div className="split">
            <h2>Who can move your money.</h2>
            <div className="custody">
              {CUSTODY.map((text) => (
                <p key={text}>{text}</p>
              ))}
              <a href={DOCS_URL}>Read the details in the docs</a>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <p className="shout" aria-hidden="true">
          Shhh.
        </p>
        <div>
          <OpenApp onFollow={() => setLeaving(true)} />
          <p className="small">{REGIONS}</p>
        </div>
      </footer>
    </div>
  )
}
