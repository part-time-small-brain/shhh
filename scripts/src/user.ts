import {
  decodePool,
  decodeUserAccount,
  deposit,
  loadPhoenixAccounts,
  openUser,
  placeMarketOrder,
  poolKeys,
  usdcAtoms,
  userAccount,
  withdraw,
} from '@nameless/sdk'
import { address, type Instruction } from '@solana/kit'
import { fetchDecoded, loadSigner, main, print, submit } from './send.ts'

const USAGE = `usage: pnpm user <command> [--send]
  status
  open                               create the keypair's user account (the keypair pays rent)
  deposit <usdc>                     from the keypair's USDC account
  order <symbol> <buy|sell> <base lots>
  close <symbol>                     reduce-only order for the whole position
  withdraw <usdc> <destination usdc token account>
env: RPC_URL (mainnet), KEYPAIR (alias keypair file), WS_URL (default: RPC_URL as ws)
orders fill within 5% of the mark; without --send the transaction is only simulated`
const MAX_BUY_LIMIT = 2n ** 64n - 1n
const MIN_SELL_LIMIT = 1n

function lots(text: string): bigint {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`bad base lots: ${text}`)
  return BigInt(text)
}

main(async () => {
  const [command, ...args] = process.argv.slice(2).filter((arg) => arg !== '--send')
  const signer = await loadSigner(USAGE)
  const keys = await poolKeys()
  const watch = { address: await userAccount(signer.address), decode: decodeUserAccount }

  if (command === 'status' && args.length === 0) {
    print({ alias: signer.address, userAccount: watch.address, state: (await fetchDecoded(USAGE, watch)) ?? 'no user account' })
    return
  }

  const instructions: Instruction[] = []
  if (command === 'open' && args.length === 0) {
    instructions.push(await openUser(signer, signer))
  } else if (command === 'deposit' && args.length === 1) {
    instructions.push(await deposit(signer, keys, await loadPhoenixAccounts(), usdcAtoms(args[0] ?? '')))
  } else if (command === 'withdraw' && args.length === 2) {
    const destination = address(args[1] ?? '')
    instructions.push(await withdraw(signer, keys, await loadPhoenixAccounts(), destination, usdcAtoms(args[0] ?? '')))
  } else if ((command === 'order' && args.length === 3) || (command === 'close' && args.length === 1)) {
    const pool = await fetchDecoded(USAGE, { address: keys.pool, decode: decodePool })
    const market = pool?.markets.find((m) => m.symbol === args[0])
    if (!market) throw new Error(`no pool market ${args[0]}`)
    let side = args[1]
    let baseLots: bigint
    if (command === 'close') {
      const user = await fetchDecoded(USAGE, watch)
      const position = user?.positions.find((p) => p.marketIndex === market.index)
      if (!position) throw new Error(`no open ${market.symbol} position`)
      side = position.baseLots > 0n ? 'sell' : 'buy'
      baseLots = position.baseLots > 0n ? position.baseLots : -position.baseLots
    } else {
      baseLots = lots(args[2] ?? '')
    }
    if (side !== 'buy' && side !== 'sell') throw new Error(USAGE)
    instructions.push(
      await placeMarketOrder(signer, keys, await loadPhoenixAccounts(), {
        marketIndex: market.index,
        orderbook: market.phoenixMarket,
        side,
        baseLots,
        limitPriceTicks: side === 'buy' ? MAX_BUY_LIMIT : MIN_SELL_LIMIT,
        reduceOnly: command === 'close',
      }),
    )
  } else {
    throw new Error(USAGE)
  }
  await submit(USAGE, signer, instructions, watch)
})
