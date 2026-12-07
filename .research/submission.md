# Submission draft (Solana Perps and Prediction Markets, closes 2026-12-08 16:00 ET)

Fill the links once mainnet is live. Keep every claim true to what runs on the day; cut a line rather than overstate it.

## Name

nameless

## One line

Trade Phoenix perps without tying the trades to your wallet: fund a browser-only account through Privacy Cash or Cloak and trade from a shared pool that shows Phoenix one trader.

## Description

Every perp trade on Solana is tied to a wallet, and wallets are easy to follow. Copy traders, MEV bots and anyone with an explorer can see a trader's size, entries and liquidation price, and work back to who they are.

nameless keeps your trades away from your wallet:

- **Your wallet stays out of trading.** It signs one message, twice, and the signature becomes a private account that lives only in your browser tab. Beyond that it only signs its own deposits into a privacy rail, their plans' key messages and, for Cloak, Cloak's key registration and withdrawal requests. It never signs, pays for or appears in a trade.
- **Funding goes through Privacy Cash.** Your wallet deposits USDC into Privacy Cash, and Privacy Cash pays round amounts to the private account at the privacy level you pick (Fast, Balanced or Max). Before you confirm, you see every payment, its fee, when it arrives and a privacy score: how many comparable Privacy Cash deposits from the last 7 days each payment blends in with, indexed from chain by our server, minus penalties for short waits and for using the same token in and out. Fast and Balanced land within the hour, so they score red unless at least 512 comparable deposits landed in the window; Max needs at least 1,024 comparable deposits for green (4,096 if its first payment lands within the hour), so expect yellow. The app shows whichever it is.
- **Or through Cloak, with its trade-offs shown.** Cloak is a second rail in the same picker, Fast and Balanced only. Cloak's relay can read every note of a plan, so Cloak learns which wallet funded which private account, and its USDC pool is tiny (about $1,400 on 2026-12-05), so its scores are mostly red. The app says both before you confirm. Cloak's relay doesn't create USDC accounts, so a fresh private account first gets one from the sponsor ("Set up for Cloak"), with its close authority locked to the pool so the rent can't be taken back.
- **One pool, one Phoenix trader.** Our pool program holds everyone's collateral in a single Phoenix account. Each private account has its own collateral and positions in the program, with margin, funding, liquidation and insurance computed from Phoenix's on-chain mark. Phoenix's order book sees one trader: the pool.
- **No SOL needed for trading.** A sponsor (self-hosted Kora) pays fees and rent for pool transactions, with an allowlist and per-account and per-IP limits, paid back by flat deposit and withdrawal fees, so the private account trades without SOL.
- **Exit through a rail too.** The private account deposits back into Privacy Cash or Cloak and the rail pays a fresh wallet you name, with checks that block your wallet, the accounts it shared on connect, its earliest funder we can find, our sponsor and the private account itself. A Cloak exit needs the destination to already have a USDC account. Both rails make a depositor pay its own fee, so if the private account holds under 0.005 SOL, your wallet first deposits 0.03–0.05 SOL into Privacy Cash (whichever rail the exit uses) and 0.01 SOL reaches the private account; the rest stays in Privacy Cash under that plan. The app says plainly what that costs: every exit receives exactly 0.01 SOL, Privacy Cash's relayer sees both sides however long you wait, the step is not scored, and doing it right away is red because timing links the two; you can wait 30 to 90 minutes to weaken that.

Non-custodial: only the private account that owns a position can withdraw it, the program never pauses withdrawals, and no admin or keeper action moves user funds (a liquidation charges the liquidated account a fee, half to the caller). A stale Phoenix mark holds withdrawals for accounts with open positions until it updates. The app sends withdrawals through our sponsor, so they wait while it is down or out of SOL, or while you are in a blocked region. The program's upgrade key could, and the app says so. Anyone with a pool account can liquidate an unhealthy one; we run a bot that does.

## What stays public (said in the app too)

- Your wallet's deposit into Privacy Cash or Cloak, which analytics firms label.
- Each private account's collateral and positions in our program. We hide who, not what.
- The pool's total position on Phoenix.
- Amounts and timing can still narrow the link between your deposit and your private account; the score shows by how much.
- The direct exit pays a wallet you name straight from the pool, which links your private account to that wallet on-chain, and the private account's RPC sees that address. The exit through a rail avoids this.

## Who else sees what (also said in the app)

- None of our servers sees your wallet: the sanctions check runs in your browser against the few Solana addresses OFAC lists (4 as of 2026-11-20, exact match, no exposure analysis, so a modified client skips it); Privacy Cash's relayer screens deposits on its side, Cloak's relay each withdrawal.
- Our sponsor's host sees your private account with your IP, and gets a request from your IP when you preview a plan (not its amounts). It logs no IPs or private accounts (IPs are held in memory for rate limits only); you trust us and the proxy in front of it.
- Privacy Cash's relayer sees your IP and both sides of a funding or exit.
- Cloak sees more: the plan's viewing key is registered to your wallet, so Cloak can read every note of the plan and learns which wallet funded which private account. Every Cloak withdrawal's screening quote request names your wallet and the recipient (Cloak likely passes them to its screening provider), and your wallet signs each withdrawal request. Private from the public, not from Cloak.
- Each RPC provider sees your IP with one side: your wallet's, your private account's, or a rail exit's destination.

## Why Solana

Phoenix's on-chain order book and mark price let a program margin and liquidate many accounts against one venue account without an off-chain risk engine. Privacy Cash and Cloak give live, relayed privacy pools; their crowds are small enough that we show the size on every plan. v1 transactions and sponsored fees make a private account feel like a normal trading app.

## Built during the hackathon (all of it)

- `programs/pool` (Rust, Pinocchio, Phoenix CPI): 11 instructions; cross margin, funding, liquidation, insurance that absorbs, up to its balance, anything Phoenix does to the pool account (below zero the pool pauses new orders and deposits), protocol fee, caps. LiteSVM tests against Phoenix's mainnet programs, including a random-sequence solvency invariant with simulated ADL. Internal security review; not audited.
- `packages/sdk`: builders for every instruction, decoders, Phoenix mark reading that matches the program byte for byte, margin and liquidation price math.
- `packages/core`: alias derivation, a guard that refuses any transaction touching the main wallet, the privacy planner and score, exit checks, the OFAC address check.
- `packages/rails`: Privacy Cash (USDC and SOL) and Cloak (USDC) adapters with per-plan note keys and a resumable journal that reopens a plan on the rail it started on.
- `apps/server`: Kora sponsor proxy, liquidation bot, crowd indexer for both rails' USDC pools, geofence.
- `apps/web`: the app.

Open source used: Pinocchio, Phoenix Rise SDK, LiteSVM, Privacy Cash SDK, Cloak SDK, Kora, @solana/kit, @solana/web3.js.

## Links

- Repo: <public repo URL after the history purge>
- Live app: <URL>
- Video: <URL>
- Program: `82Rp5NUG8AbYtBqEtXX7dGrVSQiwBn8rFSHCD1BoFRu4`, pending mainnet deploy (M1 in `checks.md`); fill the live caps once set

## Limits

Unaudited, small caps, one disclosed upgrade key (Squads after the hackathon). Mainnet checks still to run before submitting, with results in `checks.md`: C1 (Phoenix trader registration), C4 and C8 (fund and exit through Privacy Cash), R5 (fund through Cloak), R2, M1–M3 (deploy, round trip, liquidation) and G1–G4 (privacy review); cut any claim above that one of them fails. Not for evading the law: we geofence and screen, and the copy says "privacy from the public".

# Demo video script (about 3 minutes)

1. **The problem, 15 s.** An explorer page of a known trader's perp history next to their wallet. "Every trade you make is tied to this."
2. **Connect, 15 s.** Connect a wallet, sign the message twice, the private account appears. Point out it lives in the tab and the wallet never trades.
3. **Fund, 40 s.** Show the rail picker: Privacy Cash, or Cloak with its red score and its "Private from the public, not from Cloak" line. Pick Privacy Cash, enter an amount, flip Fast / Balanced / Max: the table, fees, timing and score change. Show the score moving with the level: expect Fast and Balanced red and Max yellow. Read the honest copy. Confirm Max for the recording (or confirm Balanced and say on camera that it is red), show the wallet deposit and the first payment landing.
4. **Trade, 40 s.** Deposit to the pool (no SOL on the private account, sponsor pays). Long SOL, show the position with entry, mark, PnL and liquidation price. Show the pool's single Phoenix trader account and its trade: every user's fill is the pool's.
5. **What the chain sees, 20 s.** The panel: the wallet's side and the private account's side, read on separate RPCs, and its verdict on whether anything links them, including timing. Funding that lands within the hour makes it yellow: read it as it comes out.
6. **Exit, 30 s.** Close, withdraw, exit through a rail to a fresh wallet. Show the SOL step and its red warning. Try the main wallet first: refused. Cut between recorded steps; the plan's timing is not real time.
7. **Close, 20 s.** Non-custodial, liquidations by anyone, insurance, what stays public, what's next (encrypted ledger, more rails, more markets).
