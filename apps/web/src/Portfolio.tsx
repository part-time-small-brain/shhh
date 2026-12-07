import type { Address } from '@solana/kit'
import type { AccountName } from './accounts.ts'
import type { Session } from './Connect.tsx'
import type { Pool } from './usePool.ts'

export type PredictionsGate = { sponsor: Address | undefined; blocked: boolean; allowed: boolean; onAllow: () => void }

type Props = {
  session: Session
  pool: Pool
  visible: boolean
  account: AccountName
  onAccount: (account: AccountName) => void
  predictions: PredictionsGate
  onFunding: (account: AccountName, open: boolean) => void
}

export function Portfolio(_: Props) {
  return <p className="hint">Portfolio</p>
}
