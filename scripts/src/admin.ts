import {
  addMarket,
  CANONICAL_MINT,
  claimFees,
  closeInsurancePosition,
  createAta,
  decodePool,
  fundInsurance,
  initPool,
  loadPhoenixAccounts,
  type MarketParams,
  poolKeys,
  setAdmin,
  setCaps,
  setFees,
  setPaused,
  setRentReceiver,
  setProtocolFee,
  USDC_MINT,
} from '@shhh/sdk'
import { address, type Instruction } from '@solana/kit'
import { registerTrader } from './register.ts'
import { bps, env, fetchDecoded, loadSigner, main, print, submit, usdcAtoms } from './send.ts'

const USER_CAP = 50_000_000n
const POOL_CAP = 500_000_000n
const FEES = { deposit: 10_000n, withdraw: 10_000n, order: 10_000n, chargeRent: true }
const MARKETS: MarketParams[] = [
  {
    index: 0,
    symbol: 'SOL',
    orderbook: address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2'),
    imBps: 2000,
    mmBps: 1000,
    liqFeeBps: 50,
  },
  {
    index: 1,
    symbol: 'BTC',
    orderbook: address('AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7'),
    imBps: 2000,
    mmBps: 1000,
    liqFeeBps: 50,
  },
]
const USAGE = `usage: pnpm admin <command> [--send]
  status
  register-trader            register the pool's Phoenix trader through Phoenix's onboarding API (Phoenix co-signs), before init
  init                       pool token accounts, init_pool ($50 user / $500 pool caps), SOL and BTC markets, $0.01 deposit, withdraw and order fees, rent charging on, paused
  fee <bps>                  protocol fee, 0-10
  fees <deposit> <withdraw> <order> <on|off>  flat fees in USDC (each at most 0.05); on charges each account its rent on its first deposit
  rent-receiver <address>    where rent from accounts the sponsor paid for goes when they close (the sponsor's address)
  caps <user usdc> <pool usdc>
  pause | unpause
  fund-insurance <usdc>      from the keypair's USDC account
  claim-fees <usdc> <destination usdc token account>
  close-insurance <symbol>   close the pool's insurance position in a market within 1% of the mark (any keypair)
  set-admin <keypair file>   hand the admin role to the key in that file; it signs too
env: RPC_URL (mainnet), KEYPAIR (admin or funder keypair file), WS_URL (default: RPC_URL as ws)
without --send the transaction is only simulated and the pool state after it is printed`

main(async () => {
  const [command, ...args] = process.argv.slice(2).filter((arg) => arg !== '--send')
  const keys = await poolKeys()
  const watch = { address: keys.pool, decode: decodePool }

  if (command === 'status' && args.length === 0) {
    print({ ...keys, state: (await fetchDecoded(USAGE, watch)) ?? 'not initialized' })
    return
  }

  const signer = await loadSigner(USAGE)
  if (command === 'register-trader' && args.length === 0) {
    await registerTrader(env('RPC_URL', USAGE), signer, keys, process.argv.includes('--send'))
    return
  }
  const instructions: Instruction[] = []
  if (command === 'init' && args.length === 0) {
    instructions.push(
      await createAta(signer, keys.pool, USDC_MINT),
      await createAta(signer, keys.pool, CANONICAL_MINT),
      initPool(signer, keys, USER_CAP, POOL_CAP),
      ...MARKETS.map((market) => addMarket(signer, keys, market)),
      setFees(signer, keys, FEES),
      setPaused(signer, keys, true),
    )
  } else if (command === 'fee' && args.length === 1) {
    instructions.push(setProtocolFee(signer, keys, bps(args[0] ?? '')))
  } else if (command === 'fees' && args.length === 4 && (args[3] === 'on' || args[3] === 'off')) {
    const [deposit, withdraw, order] = args.slice(0, 3).map((arg) => usdcAtoms(arg))
    instructions.push(
      setFees(signer, keys, { deposit: deposit!, withdraw: withdraw!, order: order!, chargeRent: args[3] === 'on' }),
    )
  } else if (command === 'rent-receiver' && args.length === 1) {
    instructions.push(setRentReceiver(signer, keys, address(args[0] ?? '')))
  } else if (command === 'caps' && args.length === 2) {
    instructions.push(setCaps(signer, keys, usdcAtoms(args[0] ?? ''), usdcAtoms(args[1] ?? '')))
  } else if ((command === 'pause' || command === 'unpause') && args.length === 0) {
    instructions.push(setPaused(signer, keys, command === 'pause'))
  } else if (command === 'fund-insurance' && args.length === 1) {
    instructions.push(await fundInsurance(signer, keys, await loadPhoenixAccounts(), usdcAtoms(args[0] ?? '')))
  } else if (command === 'claim-fees' && args.length === 2) {
    const destination = address(args[1] ?? '')
    instructions.push(await claimFees(signer, keys, await loadPhoenixAccounts(), destination, usdcAtoms(args[0] ?? '')))
  } else if (command === 'set-admin' && args.length === 1) {
    instructions.push(setAdmin(signer, keys, await loadSigner(USAGE, args[0])))
  } else if (command === 'close-insurance' && args.length === 1) {
    const market = (await fetchDecoded(USAGE, watch))?.markets.find((candidate) => candidate.symbol === args[0])
    if (!market) throw new Error(`no pool market ${args[0]}`)
    instructions.push(
      await closeInsurancePosition(signer, keys, await loadPhoenixAccounts(), market.index, market.phoenixMarket),
    )
  } else {
    throw new Error(USAGE)
  }
  await submit(USAGE, signer, instructions, watch)
})
