import { appPath, Link } from '../router.tsx'
import { useDark } from '../theme.ts'
import { CUSTODY, DOCS_URL, HERO, PUBLIC, REGIONS } from './copy.ts'
import { Scene } from './Scene.tsx'
import './landing.css'

const OpenApp = () => (
  <Link href={appPath()} className="cta">
    Open app
  </Link>
)

export function Landing() {
  const [dark, switchTheme] = useDark()
  return (
    <div className="landing">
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
          <OpenApp />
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
          <OpenApp />
          <p className="small">{REGIONS}</p>
        </div>
      </footer>
    </div>
  )
}
