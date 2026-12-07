import type { ReactNode } from 'react'
import { Logo } from '../Logo.tsx'
import { appPath, Link } from '../router.tsx'
import { DOCS_URL, FAQ, FLOW, HERO, HOSTED_SCORE, NAV, PUBLIC, RAILS, SAFETY, STEPS, WATCHERS } from './copy.ts'
import './landing.css'

export function Landing() {
  return (
    <div className="landing" id="top">
      <header className="lnav">
        <a href="#top" className="lbrand">
          <Logo size={30} />
          shhh
        </a>
        <nav aria-label="Main">
          {NAV.map(({ id, label }) => (
            <a key={id} href={`#${id}`}>
              {label}
            </a>
          ))}
          <a href={DOCS_URL}>Docs</a>
        </nav>
        <Link href={appPath()} className="cta">
          Open app
        </Link>
      </header>

      <main>
        <section className="hero">
          <div>
            <p className="pill">{HERO.status}</p>
            <h1>{HERO.title}</h1>
            <p className="lede">{HERO.lede}</p>
            <p className="lede strong">{HERO.tagline}</p>
            <Actions />
          </div>
          <figure className="flow">
            <figcaption>What the chain sees</figcaption>
            <Nodes nodes={FLOW.wallet} />
            <p className="flow-gap">{FLOW.gap}</p>
            <Nodes nodes={FLOW.alias} />
          </figure>
        </section>

        <Block id="how" kicker="How it works" title="Four steps, your wallet never trades">
          <ol className="how">
            {STEPS.map(({ title, text }, i) => (
              <li key={title}>
                <span className="num" aria-hidden="true">{i + 1}</span>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </Block>

        <Block id="rails" kicker="Rails" title="Four rails, each with its trade-off shown">
          <p>{HOSTED_SCORE}</p>
          <div className="grid">
            {RAILS.map((rail) => (
              <article key={rail.name} className="card">
                <h3>
                  {rail.name}
                  {'off' in rail && <span className="badge yellow">Off for now</span>}
                </h3>
                <dl>
                  <dt>Levels</dt>
                  <dd>{rail.levels}</dd>
                  <dt>Learns the link</dt>
                  <dd>{rail.learns}</dd>
                  <dt>Crowd</dt>
                  <dd>{rail.crowd}</dd>
                  <dt>Score</dt>
                  <dd className={'tone' in rail ? rail.tone : undefined}>{rail.score}</dd>
                </dl>
                {'off' in rail && <p className="note">{rail.off}</p>}
              </article>
            ))}
          </div>
        </Block>

        <Block id="public" kicker="What stays public" title="We hide who, not what">
          <Table head={['What', 'Who can see it']} rows={PUBLIC} />
          <h3>Who else sees what</h3>
          <Table head={['Who', 'Sees']} rows={WATCHERS} />
        </Block>

        <Block id="safety" kicker="Safety" title="Who can move the money">
          <div className="grid three">
            {SAFETY.map(({ title, text }, i) => (
              <article key={title} className={i === 0 ? 'card wide' : 'card'}>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </Block>

        <Block id="faq" kicker="FAQ" title="Questions">
          <dl className="faq">
            {FAQ.map(({ question, answer }) => (
              <div key={question}>
                <dt>{question}</dt>
                <dd>{answer}</dd>
              </div>
            ))}
          </dl>
        </Block>

        <section className="final">
          <h2>{HERO.tagline}</h2>
          <Actions />
        </section>
      </main>

      <footer className="lfoot">
        <span className="lbrand">
          <Logo size={22} />
          shhh
        </span>
        <span>{HERO.status}</span>
        <a href={DOCS_URL}>Docs</a>
      </footer>
    </div>
  )
}

function Actions() {
  return (
    <div className="actions">
      <Link href={appPath()} className="cta big">
        Open app
      </Link>
      <a href={DOCS_URL} className="cta big ghost">
        Read the docs
      </a>
    </div>
  )
}

function Nodes({ nodes }: { nodes: { name: string; note: string }[] }) {
  return (
    <ol>
      {nodes.map(({ name, note }) => (
        <li key={name}>
          <b>{name}</b>
          <span>{note}</span>
        </li>
      ))}
    </ol>
  )
}

function Block({ id, kicker, title, children }: { id: string; kicker: string; title: string; children: ReactNode }) {
  return (
    <section id={id}>
      <p className="kicker">{kicker}</p>
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function Table({ head, rows }: { head: [string, string]; rows: string[][] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([what, who]) => (
            <tr key={what}>
              <td>{what}</td>
              <td>{who}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
