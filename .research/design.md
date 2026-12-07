# Design

Working name: nameless (rename later). Updated 2026-12-04. Build plan and task split: `plan.md`. How to write the program: `solana-programs.md`.

## One line

Fund privately, trade Phoenix perps from a shared pool. Nobody can tie your trades to your wallet, and Phoenix's order book shows one trader: the pool.

## How it works

```text
Main wallet W ──▶ Privacy Cash ──relayed, unlinked──▶ alias A (browser key)
                                                         │ deposit (A signs, sponsor pays SOL)
                                                         ▼
                               ┌──────── POOL PROGRAM (ours) ────────┐
                               │ one UserAccount per alias:          │
                               │   collateral, positions, funding    │
                               │ margin, fees, funding at Phoenix    │
                               │   on-chain mark                     │
                               │ liquidate: anyone can call          │
                               │ insurance for bad debt              │
                               └──────────────┬──────────────────────┘
                                              │ CPI signed by the Pool PDA
                                              ▼
                               ONE Phoenix trader account (authority = Pool PDA)
                               all collateral lives here (USDC via Ember)

Exit: A withdraws from the pool (Phoenix → Ember → A) ──▶ A deposits into Privacy Cash ──▶ any fresh address
      A pays that deposit's fee itself (Privacy Cash requires it): W deposits 0.03-0.05 SOL into Privacy Cash, 0.01 SOL arrives at A, right away or 30-90 min later (decided 2026-12-05; the relayer sees both W and A in this step)
```

- Non-custodial: all collateral sits on the pool's Phoenix account, controlled only by the program. Only the alias that owns a UserAccount can withdraw its free collateral. Admin and keeper actions cannot move user funds. Withdrawals cannot be paused; one fails only if the user lacks free collateral, the mark is stale while they hold a position, or Phoenix queues it.
- The upgrade authority could change the program. It is one disclosed key and the app says so (Squads multisig after the hackathon).
- The liquidation bot (our server, or anyone) only calls `liquidate`, `reconcile`, and `close_account` on accounts that never deposited, 7 days after opening (rent to the rent receiver).
- The sponsor (Kora) pays SOL fees and rent so aliases never hold SOL.

## What the hackathon version hides

| | Hidden? |
|---|---|
| Which wallet owns an alias | yes, funding comes through Privacy Cash |
| Individual traders on Phoenix's order book | yes, one trader: the pool |
| Each alias's collateral and positions | **no**: readable from our program's UserAccounts |
| Pool total | no, public on Phoenix |

v2 (pitch slide, not built): encrypted ledger so per-alias positions are hidden too (candidates: Helius Privacy Rings private escrows via CPI, Arcium MXE, ZK notes), internal netting of opposite orders at mid.

## Rails

| Rail | Use | Fee per withdrawal | Min |
|---|---|---|---|
| Privacy Cash | hackathon rail, unlinks W↔A | 0.35% + 0.006 SOL (~$0.41) | 2 USDC |
| Cloak, Umbra | later | | |

Crowd size in the app comes from Shielded Sol's free API (`GET https://www.shieldedsol.com/api/v1/protocols`, id `privacy-cash`), fetched and cached by our server. Snapshot 2026-12-04: Privacy Cash $1.55M (USDC pool $840K).

## Helius

| Use | Where |
|---|---|
| RPC, separate keys for W and alias traffic | web, server |
| LaserStream: Phoenix mark and pool UserAccount updates for the liquidation bot | server |
| Sender: landing alias and liquidation txs | server |
| Priority fee API: the one app-wide fee policy | server |
| "What the chain sees" panel: not Helius Enhanced via our server (that server would see both addresses); plain `getTransaction` per side on each side's own RPC (decided 2026-12-05) | web |
| Webhooks: Privacy Cash withdrawals landing on an alias, to start the deposit step | server |
| Privacy Rings: v2 encrypted ledger candidate (check H1) | later |

Hackathon participants get the Helius Developer plan free for a month.

## Privacy levels

The user picks; the app never forces a wait. Chunks are Privacy Cash withdrawals to the alias, each then deposited into the pool.

| Level | Chunks | Spacing | Extra |
|---|---|---|---|
| Fast | 1 | none | round amount, funds only part of the deposit |
| Balanced | 3 | a few minutes, random | round sizes |
| Max | 5 | spread over hours (tab open or come back) | none yet: USDC in and out, so the score gets no asset-hop credit (SOL-in hop is a later step) |

One way: $1,000 costs $3.91 / $4.73 / $5.55; $10,000 costs $35.41 / $36.23 / $37.05. Exit costs about the same again. Small amounts blend in already, so the app suggests fewer chunks for them.

## Program model

- Units: Phoenix base lots, quote lots and ticks everywhere. No floats.
- Markets: allowlist, SOL and BTC.
- Positions mirror Phoenix's `TraderPosition` (`base_lots`, `virtual_quote_lots`); unrealized PnL uses `phoenix-rise-math`.
- Margin: initial 20% (max 5x), maintenance 10%, stricter than Phoenix's, so the pool account stays far from Phoenix's own liquidation.
- Equity = collateral + Σ unrealized PnL at mark − funding owed. Phoenix taker fees on each fill are debited from collateral at fill time, rounded up.
- Funding: each Position stores a funding snapshot and pays or receives Phoenix's cumulative rate on its own size. Summed over users this equals what Phoenix charges the pool.
- Orders: alias signs `place_market_order`; the program checks margin at mark, CPIs a Phoenix market order signed by the Pool PDA, updates the position from the actual fill.
- Liquidation: anyone calls `liquidate` when equity < maintenance; close on Phoenix within mark ± mm_bps/2 (5% at mm 1000); fee only from remaining positive equity, half to caller, half to insurance. Negative equity is written off against `insurance` (seeded by us); insurance below zero pauses new orders and deposits. Withdrawals stay open but pay pro rata: each one pays what is asked and debits `ceil(amount × total_collateral / (total_collateral + insurance))` plus the withdraw fee, the difference refilling insurance, so the deficit is shared in proportion to collateral (open PnL isn't counted) instead of landing on whoever withdraws last. Margin added during a deficit is shared the same way.
- Stale mark: older than `MAX_MARK_AGE_SLOTS` rejects orders, liquidations and withdrawals by users with open positions. Users without positions can always withdraw.
- Invariant (property-tested): pool Phoenix collateral + pool unrealized PnL ≥ Σ user equity + insurance.
- Admin: set caps, pause new orders and deposits (not while insurance is negative to unpause), add or disable a market within fixed bounds, set the protocol fee (max 10 bps) and flat fees (deposit/withdraw/order ≤ $0.05, setup ≤ $2), hand the admin role to a key that co-signs. Never withdrawals, never funds.
- Phoenix acting on the pool (ADL, its own liquidation or backstop, fee changes): every instruction compares Phoenix's account with the state recorded after the last instruction. Size and cost-basis changes go to a per-market insurance position, unexplained collateral changes to the insurance balance. Users' positions never change. Anyone can call `reconcile` (absorb now) and `close_insurance_position` (flatten it at market). Insurance below zero pauses the pool.
- Protocol fee: ceil(fill × fee_bps), accrued in the pool, claimed by the admin.
- Flat fees pay back the sponsor's SOL: deposit, withdraw and order fees (each ≤ $0.05, launch $0.01 each) and a one-time setup fee on an account's first deposit equal to its rent (plus its USDC account's if the pool holds that account's close authority) at Phoenix's SOL mark, rounded up to the cent plus one cent, all into `protocol_fees`. A withdrawal pays exactly what is asked and debits the fee on top.
- `close_account`: the owner closes an empty account any time and gets the rent back if they paid the setup fee; anyone closes an account that never deposited 7 days after it opened, rent to the admin-set rent receiver (the sponsor); accounts whose owner paid the rent, at open or through the setup fee, are never abandoned. The owner's USDC account closes with it only if its rent follows the same payer. The liquidator does this automatically.
- Accounts carry a version byte and reserved space (Pool 224 bytes, UserAccount 64) for upgrades without migration.

## Honest limits

1. Hides who, not what: each alias's position is readable from our program.
2. W's deposit into Privacy Cash is public and labelled by analytics firms.
3. Crowds are small. Big size needs Balanced or Max.
4. Relayers, indexers and RPCs see metadata (IP).
5. Unaudited program with caps; upgrade authority is one disclosed key.
6. Our program calls Phoenix directly, so Phoenix's website geoblock doesn't apply; our geofence (US, CA, UK, CU, IR, KP, SY, RU, BY; Crimea, Donetsk, Luhansk and the occupied parts of Kherson and Zaporizhzhia only through the connect attestation, since they can report as UA) and screening do. Not for evading the law, no MNPI.

## World Predictions

[Built for the hackathon](venues.md#decision-and-build-handoff-2026-12-07) as a separate tab: its own alias (same signature, domain-separated key), funding and exit through the USDC rails, World `/order` trades co-signed by a second capped sponsor, Jupiter for CASH → USDC. No Phoenix pool or shared collateral. Written clearance under World Terms §7 is requested in parallel; the maintainer runs the mainnet checks (`checks.md` P0–P4). Server rules: `apps/server/README.md`, Predictions.

## Later

- Encrypted ledger, internal netting, limit orders and TP/SL, more markets, more rails.
