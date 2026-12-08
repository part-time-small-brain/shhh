import { MAYBE_SENT } from './chain.ts'
import { errorText } from './format.ts'

const ARRIVAL_TRIES = 20
const ARRIVAL_RETRY_MS = 3_000

// where a withdrawal gets the USDC its private account is short of
export type Source = {
  free: bigint
  busy: boolean
  label: string
  cost: (amount: bigint) => bigint
  takeOut: (amount: bigint) => Promise<unknown>
  hold?: (on: boolean) => void
}

export async function cover(amount: bigint, held: () => Promise<bigint>, takeOut: (amount: bigint) => Promise<unknown>): Promise<void> {
  const before = await held()
  if (before >= amount) return
  let unsure: unknown
  await takeOut(amount - before).catch((error: unknown) => {
    if (!errorText(error).includes(MAYBE_SENT)) throw error
    unsure = error
  })
  for (let tries = 0; tries < ARRIVAL_TRIES; tries++) {
    if ((await held()) >= amount) return
    await new Promise((resolve) => setTimeout(resolve, ARRIVAL_RETRY_MS))
  }
  throw unsure ?? new Error('it was sent but is slow to show in your private account. Try again in a moment')
}
