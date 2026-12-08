import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { errorText } from './format.ts'
import { ensureSetUp, type Offer } from './world.ts'

const TYPING_MS = 600
// the sponsor co-signs for 90 s, but the quote's blockhash can run out sooner
export const OFFER_MS = 40_000
const HIDDEN_MS = 1_000

type Priced = { offer?: Offer; error?: string }

export function keepPriced(load: () => Promise<Offer>, show: (priced: Priced) => void): () => void {
  let live = true
  let timer = setTimeout(run, TYPING_MS)
  async function run() {
    try {
      const offer = await load()
      if (!live) return
      show({ offer })
      timer = setTimeout(expire, OFFER_MS)
    } catch (error) {
      if (live) show({ error: errorText(error) })
    }
  }
  function expire() {
    show({})
    if (document.hidden) timer = setTimeout(expire, HIDDEN_MS)
    else void run()
  }
  return () => {
    live = false
    clearTimeout(timer)
  }
}

export function useOffer(key: string | undefined, alias: TransactionPartialSigner | undefined, sponsor: Address | undefined, read: (alias: Address, sponsor: Address) => Promise<Offer>) {
  const [priced, setPriced] = useState<Priced & { key: string }>()
  const [round, setRound] = useState(0)
  useEffect(() => {
    setPriced(undefined)
    if (!key || !alias || !sponsor) return
    return keepPriced(
      async () => {
        await ensureSetUp(alias, sponsor)
        return read(alias.address, sponsor)
      },
      (next) => setPriced({ ...next, key }),
    )
  }, [key, alias, sponsor, round])
  // a render can come before the effect clears the last amount's price
  const now = priced?.key === key ? priced : undefined
  return { offer: now?.offer, error: now?.error, retry: () => setRound((count) => count + 1) }
}
