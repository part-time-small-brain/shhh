import type { Address } from '@solana/kit'
import { useEffect, useRef, useState } from 'react'
import type { Session } from './session.ts'
import { short } from './format.ts'
import { forgetSession } from './session.ts'

const COPIED_MS = 1_500

export function AccountMenu({ session: { main, accounts } }: { session: Session }) {
  const menu = useRef<HTMLDetailsElement>(null)
  const [copied, setCopied] = useState<Address>()
  const rows: [string, Address][] = [
    ['Your wallet', main.address],
    ['Trading account', accounts.trading.signer.address],
    ['Predictions account', accounts.predictions.signer.address],
  ]

  useEffect(() => {
    const close = (event: Event) => {
      const left = event instanceof KeyboardEvent ? event.key === 'Escape' : !menu.current?.contains(event.target as Node)
      if (left) menu.current?.removeAttribute('open')
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setCopied(undefined), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <details className="menu" ref={menu}>
      <summary>{short(main.address)}</summary>
      <ul>
        {rows.map(([label, address]) => (
          <li key={label}>
            <span>{label}</span>
            <button className="link" onClick={() => void navigator.clipboard.writeText(address).then(() => setCopied(address), () => {})}>
              {copied === address ? 'Copied' : short(address)}
            </button>
          </li>
        ))}
        <li className="hint">Never send from your wallet to these two accounts: that links them for good.</li>
        <li>
          <button className="link" onClick={() => void forgetSession().finally(() => window.location.reload())}>
            Disconnect
          </button>
        </li>
      </ul>
    </details>
  )
}
