import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example', NIMBUS_GATEWAY_TOKEN: undefined }))
vi.mock('./rails.ts', () => ({ RAILS: { 'privacy-cash': { name: 'Privacy Cash' } } }))
const { FundCosts } = await import('./FundReview.tsx')
const { grossFor } = await import('@shhh/core')

const plan = {
  id: 'p',
  rail: 'privacy-cash' as const,
  deposit: 100_000_000n,
  chunks: [{ amount: 60_000_000n, atMs: 0 }, { amount: 30_000_000n, atMs: 1 }],
  terms: { minWithdrawal: 1n, fee: (gross: bigint) => (gross * 35n) / 10_000n + 400_000n },
  bits: [8, 8],
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('FundCosts', () => {
  it('takes the pool deposit fee and the first-deposit rent off what arrives, never off what was sent', () => {
    const shown = text(renderToStaticMarkup(<FundCosts plan={plan} landing={{ pool: { depositFee: 10_000n }, setup: 300_000n }} />))
    expect(shown).toContain('Arrives in your private account $90.00')
    expect(shown).toContain('Collateral to trade with, moved in at once $89.69')
    expect(shown).toContain('Privacy Cash fee, 2 payments')
  })

  it('leaves out the rent row once the pool account is paid for, and every pool row for the predictions account', () => {
    expect(renderToStaticMarkup(<FundCosts plan={plan} landing={{ pool: { depositFee: 10_000n }, setup: 0n }} />)).not.toContain('rent')
    const predictions = renderToStaticMarkup(<FundCosts plan={plan} landing={undefined} />)
    expect(predictions).not.toContain('pool')
    expect(predictions).not.toContain('Collateral')
  })

  it('promises a later withdrawal only when the held-back amount covers the rail minimum and its fee', () => {
    const minimum = { ...plan, terms: { ...plan.terms, minWithdrawal: 2_000_000n } }
    expect(text(renderToStaticMarkup(<FundCosts plan={minimum} landing={undefined} />))).toContain('Held back in Privacy Cash, withdraw after the last payment')
    const spent = minimum.chunks.reduce((total, chunk) => total + grossFor(chunk.amount, minimum.terms.fee), 0n)
    const dust = { ...minimum, deposit: spent + 1_000_000n }
    expect(text(renderToStaticMarkup(<FundCosts plan={dust} landing={undefined} />))).toContain('Left in Privacy Cash, too small to withdraw')
  })
})
