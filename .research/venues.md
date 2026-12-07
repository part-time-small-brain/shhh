# 03 — Venues for v1: Phoenix (perps) + World (prediction markets)

Research date: **2026-12-03** (UTC ~14:00-15:30). Read-only. No wallets were created, nothing was signed or sent.

- Some calls built **unsigned** transactions or ran `simulateTransaction` with `sigVerify:false` against mainnet to measure rent and signers. These are noted where used.
- **VERIFIED** = primary source (URL), live API/RPC response, or SDK source today.
- **UNVERIFIED** = secondary source or inference.

**Scope:** Phoenix perps and, as a separate tab, World predictions are the hackathon build. The [World integration decision and build handoff (2026-12-07)](#decision-and-build-handoff-2026-12-07) supersedes the original World API research.

---

## 0. Summary

| | **Phoenix (perps)** | **World (prediction markets)** |
|---|---|---|
| Can a fresh USDC-only alias trade with **0 SOL**? | **Yes, verified by SDK source and simulation.** Registration rent, ATA rent and tx fees can all be paid by a third-party fee payer (our Kora/relayer). The alias only signs | **Unsigned builds verified** with World sponsorship; a live zero-SOL round trip is still open. |
| SOL the relayer fronts per new alias | Trader account (maxPositions 32) **8,371,840 lamports ≈ 0.00837 SOL** (128 → 0.0279 SOL) + PhUSD ATA **1,488,440 ≈ 0.00149 SOL** + fees. **≈0.010 SOL total** | Outcome-token ATA (Token-2022) ≈0.0015 SOL + user-settings PDA (113 B) 1,224,280 ≈ **0.00122 SOL** + CASH ATA if needed + fees. **≈0.003-0.005 SOL** (UNVERIFIED exact set of accounts) |
| Auth | None for trading or reads (JWT only for referral onboarding and notifications). Phoenix onboarder co-signs registration via API | World `x-api-key`; keep server-side |
| KYC | None | Requirements for our interface not verified |
| Geo | ToS excludes **US, Canada, UK** + sanctioned; prohibits VPN/proxy to evade | Enforce [World's restricted jurisdictions and eligibility rules](https://docs.world.xyz/countries) |
| Our revenue | **Flight builder codes** (our bps on routed orders) + referral program (20% of fees, needs $10k volume) | [World platform fees](https://docs.world.xyz/concepts/fees); skip for first build |
| Liquidity | DefiLlama: **$23.59m 24h, $176.9m 7d, $1.085b 30d** (2026-12-03). Phoenix API `day_volume_usd` summed over 115 markets: **$59.9m** (BTC $22.1m, SOL $8.9m) | DefiLlama: **$5.35m 7d, $19.98m 30d, TVL $205k** (2026-12-03). On-chain: **8,396** market accounts, **70,470** user-settings PDAs (≈ traders ever) |
| Initial effort (Dec 3 estimate) | ~1.5-2 days (SDK is ix-level, everything documented) | Superseded; see build handoff below. |

---

## 1. Phoenix perps (Ellipsis Labs, "Phoenix Eternal")

### 1.1 Packages, docs, endpoints

| Item | Value | Status |
|---|---|---|
| TS SDK | **`@ellipsis-labs/rise`** 0.12.1 (npm, published 2026-12-02; built on `@solana/kit`). `createPhoenixClient({ apiUrl, rpcUrl, flight?: {builderAuthority} })` | VERIFIED: npm registry; https://docs.phoenix.trade/sdk/rise.md |
| Rust SDK | `phoenix-rise` (features `api`, `cpi`) | VERIFIED: same page |
| SDK repo / examples | https://github.com/Ellipsis-Labs/rise-public (`ts/examples/03-build-limit-order-ix.ts`, `06-flight-market-order.ts`, `07-onboard-trader-delegated.ts`, `10-builder-onboarding-tx.ts`, `11-accept-escrow-request.ts`) | VERIFIED |
| Docs | https://docs.phoenix.trade (index: https://docs.phoenix.trade/llms.txt). Key pages: `/sdk/register.md`, `/sdk/collateral.md`, `/sdk/orders.md`, `/builder-codes.md`, `/phoenix/matching-engine/fees.md`, `/phoenix/collateral-and-accounts/collateral.md` | VERIFIED |
| REST | `https://perp-api.phoenix.trade` (OpenAPI "Phoenix Eternal API"); WS `wss://perp-api.phoenix.trade/v1/ws`. Public reads: `/v1/exchange/snapshot`, `/v1/view/exchange/keys`, `/v1/view/exchange/markets`, `/v1/view/orderbook/{SYM}`, `/v1/markets/stats/latest` | VERIFIED (live calls) |
| CLI | Phoenix CLI documented at https://docs.phoenix.trade/cli/index.md | VERIFIED (page exists) |

### 1.2 Program IDs and key accounts (mainnet)

| Item | Address | Status |
|---|---|---|
| Phoenix program | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | VERIFIED: snapshot `exchange.programId`; `ts/src/core/constants.ts` |
| Flight (builder codes) program | `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W` | VERIFIED: `rust/ix/src/flight/constants.rs` |
| Ember (USDC ↔ Phoenix collateral wrapper) | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy`; Ember state `6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz` | VERIFIED: `ts/src/core/constants.ts` |
| Canonical collateral mint "PhUSD" | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A`. Legacy SPL Token, 6 dp, supply 23.47m (≈ USDC inside Phoenix); mint/freeze authority = Ember state | VERIFIED (RPC `getAccountInfo`) |
| Global config / vault / withdraw queue | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` / `csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu` / `3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K` | VERIFIED: `/v1/view/exchange/keys` |
| Hawkeye (risk read helper) | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | VERIFIED: https://docs.phoenix.trade/sdk/on-chain-programs.md |
| Exchange state | `exchangeStatusFeatures: [initialized, active, gated]`, so trader accounts must be **onboarded** (activated) by a Phoenix onboarder or a Flight builder. `withdrawalsAvailable: true` | VERIFIED: `/v1/exchange/snapshot` |

### 1.3 Matching and markets
- On-chain FIFO order book plus "spline" liquidity (makers' on-chain price curves); everything settles in the Phoenix program. **115 markets**: crypto, FX, commodities, equities, pre-IPO. VERIFIED: https://docs.phoenix.trade/phoenix/matching-engine/matching-engine.md; `/v1/view/exchange/markets`.
- Depth sample: `/v1/view/orderbook/SOL` showed SOL bids of 58 / 77 / 104 / 448 / 2,018 / 2,960 SOL in the top 0.1 USD, and >10k SOL by −0.27%. VERIFIED (2026-12-03).
- Lot sizes: SOL `baseLotsDecimals 2` (0.01 SOL ≈ $0.67 minimum lot), ETH 3 (0.001), BTC 4 (0.0001). Max leverage (tier 1): SOL 25x, ETH 25x, BTC 40x. VERIFIED: snapshot `markets[].baseLotsDecimals/leverageTiers`. **No separate USD minimum order found** (UNVERIFIED).
- Funding: hourly interval, 8h period. VERIFIED (snapshot `fundingConfig`).

### 1.4 Order types
- Market (IOC, no limit), IOC with price cap, FOK, Limit, Post-only.
- Modifiers: reduce-only, `last_valid_slot` expiry, `match_limit`, cancel-existing.
- Self-trade: Abort / CancelProvide / DecrementTake.
- Plus TP/SL (mark-price triggers), position conditional (bracket) orders, isolated subaccounts, and TWAP history endpoints.
- VERIFIED: https://docs.phoenix.trade/phoenix/matching-engine/order-types.md, `/sdk/orders.md`.

SDK builders:
- `client.orderPackets.buildMarketOrderPacket({symbol, side, baseUnits})` then `client.ixs.buildPlaceMarketOrder({authority, symbol, orderPacket, traderPdaIndex:0, traderSubaccountIndex:0})`.
- `buildPlaceLimitOrder`, `buildCancelOrdersById`, `buildCancelAll`, `buildPlaceStopLoss`, `buildCreateConditionalOrdersAccount` + `buildPlacePositionConditionalOrder`.
- Server-built variants: `client.api.orders().placeIsolatedMarketOrder(...)` etc. (REST `/v1/…build-isolated-market-order-transaction`).

### 1.5 Account creation flow and rent — who pays (key question)

**Registration / activation (no referral code), the path for us.** VERIFIED: https://docs.phoenix.trade/sdk/register.md, rise-public `ts/examples/10-builder-onboarding-tx.ts`.
1. `POST /v1/exchange/build-register-ixs {traderAuthority: <alias>, txFeePayer: <relayer>, maxPositions: 32}`. It returns 2 ixs (`RegisterTrader` + delegated onboarding signed by Phoenix onboarder `EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z`) and `traderPda`.
2. Build the tx locally with **fee payer = relayer**, sign with the relayer only.
   - "`traderAuthority` is only the pubkey used to derive the trader account; it is not required to be a signer."
3. `POST /v1/exchange/send-register-ixs {transaction, traderAuthority, txFeePayer, maxPositions, traderPdaIndex:0, traderSubaccountIndex:0}`. Phoenix "validates, signs with the Phoenix onboarder, simulates, verifies the onboarder pays no lamports, sends."
4. The payer "pays trader-account rent and becomes the trader header `funding_key`". VERIFIED: rise-public `programs/trader-onboarder/README.md`.
   - Whether rent returns to `funding_key` on account close is UNVERIFIED.

**Measured rent.** VERIFIED today by mainnet `simulateTransaction` of the API-built register tx (random authority, funded payer, `sigVerify:false`):

| maxPositions | Trader PDA size | Rent (lamports) | SOL |
|---|---|---|---|
| 32 | 1,520 B | 8,371,840 | 0.00837 |
| 128 (default) | 5,360 B | 27,879,040 | 0.0279 |

Payer balance delta for maxPositions=32 was 8,381,840 = rent + 10,000 lamports of signature fees. No other account paid. **Use `maxPositions: 32`.**

**Alternative: Flight onboarding** (one on-chain ix `flight.buildOnboardTraderIx`, signed by our onboarding key + fee payer; "the fee payer pays for the new trader account. The trader's wallet does not sign").
- This consumes our builder's limited onboarding allowance ("default allowance… contact us for more").
- VERIFIED: https://docs.phoenix.trade/builder-codes.md.

**Deposit** (`client.ixs.buildDepositIxs({authority, traderPdaIndex, traderSubaccountIndex, amount, feePayer?})`). It returns 3 ixs:
1. Create the alias's **PhUSD ATA** if needed, with `payer = feePayer ?? authority`.
2. Ember wrap USDC → PhUSD.
3. `DepositFunds`.

- **The ATA rent payer is our relayer if we pass `feePayer`.** Rent is 165 B → **1,488,440 lamports (0.00149 SOL)** at current rent. VERIFIED: rise-public `ts/src/ixs/collateral.ts` lines ~175-215; rent from RPC `getMinimumBalanceForRentExemption(165)`.
- The alias signs as `authority` (it owns the USDC). USDC deposit cooldown is 0 slots. VERIFIED: collateral docs.

**Placing orders**
- `PlaceMarketOrder` takes `trader` as a **read-only signer** and creates no accounts, so it needs **no rent** and the fee payer can be anyone. VERIFIED: rise-public `ts/src/core/ixBuilders/PlaceMarketOrder/ix.ts`.
- Stop-loss uses a separate writable-signer **`funder`** for its per-trader/per-asset stop-loss account rent (can be the relayer). Conditional-orders account uses a **`payer`** (can be the relayer). VERIFIED: `PlaceStopLoss/ix.ts`, `CreateConditionalOrdersAccount/ix.ts`. Sizes not measured.
- A **position authority** (delegate) can trade but cannot withdraw. VERIFIED: https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts.md.

**Withdraw** (`client.ixs.buildWithdrawIxs`, 5 ixs):
1. PhUSD ATA (if needed).
2. Approve Ember.
3. USDC ATA (if needed).
4. `WithdrawFunds`.
5. Ember unwrap.

- ATA payers = `feePayer`.
- Fee: **0.50 USDC** for immediate USDC withdrawals; queued withdrawals up to 0.50 USDC. Shared withdrawal budget 2,000,000 USDC with a FIFO queue when exhausted. Values as of 2026-11-12. VERIFIED: https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral.md.

**Conclusion:** a Phoenix alias needs **zero SOL**. The relayer fronts ≈0.0099 SOL one-time per alias (0.00837 trader + 0.00149 ATA) plus ~5-10k lamports per tx.

### 1.6 Fees and what we can earn

| Item | Value | Status |
|---|---|---|
| Taker / maker | **3.5 bps / 0.5 bps** (FX 0.35 / 0.05 bps). API: SOL `takerFeeMicro 350, makerFeeMicro 50` | VERIFIED: fees.md; `/v1/view/market/SOL` |
| Withdrawal | 0.50 USDC (USDC), 0 (SOL) | VERIFIED |
| **Flight builder fee (ours)** | We register a builder (on-chain, via https://flight.phoenix.trade or code) and **set our bps at registration**; the fee is added on top of exchange fees, charged on taker and maker fills. Market and crossing fills pay us **directly** into our builder trader account; resting / TP-SL fills pay T+1 as a **pending payment** we claim (`client.ixs.buildAcceptEscrowRequest`) then withdraw. Per-order override: `feeBpsOverride`. SDK auto-wraps orders when `flight.builderAuthority` is set. "Flight support in Rise is currently in beta." Max bps not found | VERIFIED: https://docs.phoenix.trade/builder-codes.md, `ts/src/flight/README.md`. Cap UNVERIFIED |
| Referral program | Referrer earns 20% (tier 1) / 10% (tier 2) of referred users' fees for their first $100M volume; referee gets 10% fee discount. Requires ≥$10k lifetime volume to create a code. Activation through `/v1/referral/activate-tx` needs a JWT session and the **authority must sign** ("A separate payer can fund transaction fees and account rent") | VERIFIED: https://docs.phoenix.trade/incentive-programs/referral-program.md |
| Phoenix guidance | "We recommend creating a **dedicated embedded wallet for each user** who interacts with Phoenix", which matches our alias model | VERIFIED: builder-codes.md, Flight README |

### 1.7 Auth, KYC, geo
- **Auth:** "Most exchange, market, and trader read endpoints are public." JWT (wallet-signed challenge → 15 min access / 7 day refresh) is needed only for referral activation, notifications and higher limits. "Auth does not replace Solana transaction signing." VERIFIED: https://docs.phoenix.trade/api/index.md, `/sdk/auth.md`.
- **KYC:** none found. UNVERIFIED (absence).
- **Geo / ToS:**
  - Restricted Persons are residents, citizens or located in **USA, Canada, UK**, plus comprehensively sanctioned territories.
  - "You must not use… VPN, proxy server, the Tor network, remote desktop or **hosted infrastructure**… intended to mask… your true location." Our relayer/proxy must not be framed or used as geo-evasion, and our UI should geofence every country its terms restrict (`apps/server/README.md`, Geofence).
  - Annex A (referral/marketing) requires disclaimers if promoting.
  - VERIFIED: https://www.phoenix.trade/terms-of-service (fetched 2026-12-03).
- API calls worked from our IN egress. VERIFIED.

### 1.8 Liquidity / volume (source + date)
- DefiLlama derivatives, Solana: **Phoenix $23.59m (24h), $176.86m (7d, −46.75% WoW), $1.085b (30d)**, 3rd on Solana after Jupiter and GMX. https://defillama.com/protocols/derivatives/solana, 2026-12-03.
- Phoenix API `/v1/markets/stats/latest` summed `day_volume_usd` = **$59.9m**: BTC $22.1m, SOL $8.9m, EURUSD $3.9m, ANT $3.3m, GBPUSD $3.1m, HYPE $2.5m, ETH $2.4m. Fetched 2026-12-03 ~15:00 UTC; the methodology differs from DefiLlama.
- PhUSD supply 23.47m ≈ collateral on Phoenix (RPC, 2026-12-03).

### 1.9 Step-by-step: alias wallet trades on Phoenix (v1 sequence)

Preconditions:
- Our relayer (Kora or a simple backend signer) has SOL and is allowlisted for programs: Phoenix, Ember, Flight, SPL Token, ATA, System, ComputeBudget.
- We have registered a Flight builder authority (one-time, needs its own Phoenix trader account).

1. **Alias created in browser** (fresh keypair, derived from user secret). It receives **USDC only** from the privacy rail.
2. **Register + activate** (relayer pays and signs; alias does not sign):
   - `build-register-ixs {traderAuthority: alias, txFeePayer: relayer, maxPositions: 32}`, then relayer signs and calls `send-register-ixs`.
   - Phoenix co-signs and lands it. Cost to relayer ≈ 0.00837 SOL + fees.
   - (Or `flight.buildOnboardTraderIx` signed by our onboarding key.)
3. **Deposit USDC:** `buildDepositIxs({authority: alias, amount, feePayer: relayer, traderPdaIndex: 0, traderSubaccountIndex: 0})`.
   - Tx fee payer = relayer; signers = relayer + alias. Relayer pays the 0.00149 SOL PhUSD ATA.
4. **Trade:** create the client with `flight: {builderAuthority: OUR_BUILDER}`. Then `buildMarketOrderPacket` / `buildLimitOrderPacket` and `client.ixs.buildPlaceMarketOrder({authority: alias, …})`.
   - Tx fee payer = relayer, alias signs. The Flight wrapper charges our builder bps.
   - Optional TP/SL: `buildPlaceStopLoss` with `funder = relayer`.
5. **Monitor:** `client.api.traders().getTraderStateSnapshot(alias, {traderPdaIndex: 0})`, WS trader state, `createMarginCalculator` for liquidation estimates.
6. **Close:** opposite-side market order with reduce-only.
7. **Withdraw:** `buildWithdrawIxs({authority: alias, amount, feePayer: relayer})` (−0.50 USDC fee). USDC lands in the alias's USDC ATA, then goes to the privacy rail deposit.
8. (Optional) Leave the trader account open. Closing and rent reclaim to `funding_key` is UNVERIFIED.

Effort: ~1.5-2 dev-days including Kora config.

Risks:
- SDK 0.x churn (Rise published yesterday).
- Flight "beta".
- "Gated" exchange: registration depends on Phoenix's API co-signature. If Phoenix rate-limits or blocks our builder flow, onboarding stops. Mitigation: Flight onboarding allowance.

---

## 2. World (world.xyz) prediction markets

### Decision and build handoff (2026-12-07)

**Built for the hackathon; clearance requested in parallel.** [World Terms §7](https://docs.world.xyz/terms-of-service) prohibits using mixers, obfuscation tools or other means to obscure fund origins or destinations in connection with its services. The maintainer decided (2026-12-07) to build the flow now and ask World in writing, during judging, to permit the exact rails for funding and exit. API access is not permission. If World does not permit it, take the private flow down for World; do not route around the restriction. World's geofence and eligibility rules apply regardless.

Build a separate Predictions tab with its own browser-held alias, funding and balance. No Phoenix pool, shared collateral or on-chain program change. Trades, amounts, positions and payouts remain public under the prediction alias. Reusing the perps alias or transferring directly between aliases would link the two. See [launch checks](checks.md#later-world-predictions-launch-checks).

| Verified read-only check | Result |
|---|---|
| World discovery | `GET /api/v1/events` on `api.world.xyz` returned HTTP 200 with active BTC market `WXBTC60M-26DEC070400-60`. |
| World trade builds | `GET /order` on `quote-api.world.xyz` returned unsigned synchronous v1 transactions for USDC → YES and YES → USDC on that market. `sponsorExec=false` also built both with the test sponsor as fee payer and sponsor + alias + Lander as required signers. No separate DFlow key used. |
| World standalone cash-out | CASH → USDC returned `route_not_found` for 1, 10 and 50 CASH. This does not block early sells, which can return USDC directly. |
| Jupiter standalone cash-out | Jupiter Swap API `GET /swap/v2/order` quoted 1 CASH → 0.999653 USDC. `GET /swap/v2/build` quoted 50 CASH → 49.982675 USDC and returned v1 instructions with a separate payer requested, no lookup tables, and alias as a swap signer. Both routes used Manifest. Quotes are snapshots, not guarantees. |

No transactions were signed, submitted, or simulated by us. Test addresses were disposable and unfunded. NO builds, sponsored rent, and real execution remain unverified. World builds used a 50,000-lamport priority fee and 600–700k compute units. The priority fee matched our policy; the compute limit did not.

**Build order** (backend, SDK and core built 2026-12-07; rules in `apps/server/README.md`, Predictions)

1. **Fund Predictions.** Derive and sign with a dedicated alias in the browser. Separate the USDC ATA setup in [`Fund.tsx`](../apps/web/src/Fund.tsx) from the current `open_user`/pool path. Bind funding, exit and gas plans to the intended alias so a reload or tab switch cannot change recipients. Do not move collateral between aliases.
2. **Buy and sell.** Query [World's catalog](https://docs.world.xyz/recipes/discover-markets), but show and trade only initialized markets allowed under Terms §6(k) and applicable law. Start with synchronous orders. Use [World `/order`](https://docs.world.xyz/api/order/order) with `transactionVersion=v1` and `sponsorExec=false` for sponsored trades. Browser validates quote bounds and partially signs with the alias; capped sponsor co-signs. Backend forwards that partially signed transaction to [Lander](https://docs.world.xyz/concepts/transaction-submission) using the server-only key. Lander adds its signature and submits. Confirm via alias RPC and check expiry before retrying.
3. **Convert settlement and exit.** [World auto-redemption](https://docs.world.xyz/concepts/auto-redemption) pays CASH to the holder by default and can refund rent to the outcome account owner even if sponsored. Verify payout receiver, close authority and refund; keep payouts on the prediction alias. Keep auto-close enabled for the first build. If disabled later, create the alias's CASH ATA before settlement. Add **Convert to USDC** with [Jupiter `/swap/v2/build`](https://developers.jup.ag/docs/api-reference/swap/build) (`transactionVersion=1`): show fees and min received, compile with the validated payer and config, have the alias sign and capped sponsor co-sign, then submit through alias RPC. Credit the alias's own USDC account, then reuse the USDC exit flow. Jupiter first; no aggregator abstraction. Exit rail gas requirements still apply.
4. **Enforce signing, sponsorship and eligibility.** Keep the [pool sponsor](../apps/server/src/sponsor.ts) unchanged. Use a separate capped fees-and-rent policy. Allowlist top-level and CPI programs; verify signers, mints, accounts, destinations and refunds. Block cross-venue transactions and exits to either alias or its token accounts. Resolve World's 600–700k versus Nameless's 1.4M compute limit and enforce exact app-wide config before signing. Enforce [World's jurisdiction rules](https://docs.world.xyz/countries) and screening. No main-wallet identifiers in quotes. Disclose that providers see the alias and trade details and that gas rails may see both wallets.

World [API endpoints and auth](https://docs.world.xyz/api-access/endpoints). Mints: [CASH](https://docs.world.xyz/recipes/world-quickstart) `CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH`; [Solana USDC](https://developers.jup.ag/docs/swap) `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (both 6 decimals).

> Dec 3 historical research follows, including §4 relayer suggestions and §5 access questions. Use the Dec 7 decision above for World access, routing, eligibility and sponsorship.

### 2.1 What it is
- Solana-native prediction market launched **2026-07-01** inside Phantom ("Predictions" tab) and at world.xyz. Positions are YES/NO **Token-2022** tokens in the user's wallet. Collateral and payout are in **CASH** (Bridge/Stripe stablecoin `CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH`, Token-2022, 6 dp; issuer has freeze, permanent-delegate and clawback authority).
- Entity: **World Protocol Foundation (Cayman)**, which "does not operate any website… Interface Providers" do. Third-party frontends are explicitly part of the model, and interface providers are responsible for "eligibility verification, geographic restrictions, identity verification and sanctions screening (where applicable)".
- VERIFIED: https://world.xyz/docs; terms text extracted from world.xyz `TermsPage` bundle (2026-12-03); https://github.com/chainstacklabs/world-xyz-research (re-checked 2026-09-11).

### 2.2 Program IDs and accounts (mainnet)

| Item | Address / fact | Status |
|---|---|---|
| Core vault program **prediCt** | `prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM`. Anchor, IDL withheld, upgradeable (authority `6YrRV52Eq3qmWYyMsq9Wn3kCTokk1xYQJgpKQTWrKj7b`) | VERIFIED: dossier ADDRESSES.md; live activity via RPC today |
| Makers | JanusFI `JanusXpm3gsW3c9ErNoUgHppL8dGLvZKB7uekkJEYFP` (World-controlled, shares upgrade key), BisonFI `2DNbzPochEcyCcWMbL4d9S3u9QqQEj5bbe6cSZFvKsbh` (independent) | VERIFIED (dossier) |
| Router | DFlow swap orchestrator `DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH` (IDL on-chain) | VERIFIED (dossier) |
| Operator key | `DDucv2DeUsTsg1rfAcWAnUSUVpqfdHEzxX66ARB2JYVg`: creates, resolves (`determine_outcome` writes u16 0/10000, no oracle account), pays winners (`redeem_outcome_for_user`, **pushed, no claim**), closes markets | VERIFIED (dossier) |
| Market account | 320 B, disc `dbbed53700e3c69a`. Offsets: 8 operator, 40 collateral mint, **72 YES mint, 104 NO mint**, 136 CASH vault, ~256 start/end ms. **8,396** such accounts live today | Layout VERIFIED (dossier); count VERIFIED (RPC `getProgramAccounts` dataSize 320, 2026-12-03) |
| User settings PDA | 113 B per trader, created by `create_user_settings_idempotent` inside trades. **70,470** exist today (was 29,674 on 2026-09-11) | VERIFIED (RPC gPA dataSize 113) |
| Outcome token metadata | `https://m.world.xyz/<mint>` is **open** (e.g. `{"name":"BTC Down","description":"BTC/USD closes below its open between 2026-12-03 14:40:00 UTC and 14:45:00 UTC"}`). 404s after close | VERIFIED (live curl) |
| Market cadence | Live 5-minute BTC/ETH/XRP up/down markets observed today; also sports, politics, macro (longest-dated 2029-01-20 per dossier) | VERIFIED (RPC + m.world.xyz) |

### 2.3 Matching / how a trade works
- `prediCt` is a fee-free complete-set vault: `split(N)` locks N CASH and mints N YES + N NO; `merge` reverses it; winners redeem 1:1.
- **No pricing on-chain.** A buy goes DFlow RFQ → maker (JanusFI/BisonFI) → `prediCt.split`; the user gets one leg and the maker keeps the other.
- DFlow composes the **USDC/SOL → CASH ramp in the same tx**, so a buyer can pay with USDC and never hold CASH. The World app accepts input mints CASH, USDC and SOL.
- Sell / early exit is the reverse `/order` (outcome → CASH). Resolution is operator-pushed.
- **split/merge are permissionless** (any wallet, 1.0 basis) but give no directional exposure. Single-leg buy/sell needs the off-chain quote.
- Third parties can also rest limit orders on **Manifest** books that World's router fills (Chainstack reference impl: https://github.com/chainstacklabs/world-xyz-limit-orders).
- VERIFIED: dossier reference.md and selfserve/README.md; World bundle constants (`l=[CASH, USDC, SOL]`).

### 2.4 API surfaces and access status (the blocker)

| Surface | Status 2026-12-03 | Notes |
|---|---|---|
| World app proxies `markets-api-proxy.world-xyz.workers.dev/api/v1` (catalog, WS `/api/v1/ws`), `aggregator-api-proxy.world-xyz.workers.dev` (`GET /order`, `POST /submit`), `users-api.world.xyz/api/v1` | **Gated.** `/api/v1/markets` returns `401 {"error":"Unauthorized"}`; `/order` returns 404 with empty body; `check-jurisdiction` returns 403 from IN | The world.xyz bundle (`client-*.js`) attaches `Authorization: Bearer <anonymous JWT>` obtained from **Cloudflare Turnstile** (`TURNSTILE_JWT` in localStorage) to exactly these two hosts. Not usable from our domain without circumventing bot protection, so **don't** |
| World's own order flow (for reference) | `GET /order?userPublicKey&inputMint&outputMint&amount&slippageBps&transactionVersion&prioritizationFeeLamports=auto&dynamicComputeUnitLimit=true` returns `{executionMode: sync|async, transaction, orderToken, sponsorFee?{mint,amount}, platformFee?{amount,feeBps,mode}, routePlan}`; then sign and `POST /submit {transaction, orderToken}`. Error codes include `sponsorship_unavailable` ("Gasless trading is temporarily unavailable") | Shows **World's own UX is already gasless**: the sponsor fee is deducted in CASH from output. VERIFIED (bundle `positionsTotal-*.js`, `usePortfolioPositions-*.js`) |
| World official API | `world.xyz/docs/request-access` is a Google Form (https://forms.gle/zxPQooAU2DGUjYtT6). Docs site has only intro + announcement. `api.world.xyz` 403 | VERIFIED (DocsApp bundle) |
| **DFlow Trading API** | `https://quote-api.dflow.net` (prod, **`x-api-key` required**, form https://forms.gle/eX3cghbMF8VBB9qa9, "2-5 days"). `dev-quote-api.dflow.net` is keyless but returned `route_not_found` for 5 live World mints today | VERIFIED: https://pond.dflow.net/get-started/endpoints.md, /api-key.md; live curl |
| Jupiter Swap API | `Failed to get quotes` for live World mints (no taker) | VERIFIED (live) |

**DFlow `GET /order` parameters relevant to World** (from https://pond.dflow.net/resources/trading-api/openapi.json, VERIFIED):
- `userPublicKey`: returns a ready-to-sign tx.
- **`sponsor=<wallet>`**: "the sponsor will pay the transaction fee and for token account creation, and both the user and the sponsor must sign". `sponsorExec` (default true = sponsor executes using its token accounts; false = user executes); `sponsorIntermediateCloseAuthority`.
- **`platformFeeScale`**: "platform fee scale **for World prediction market swaps** and async prediction market swaps, 3 decimals, 0-999". Plus `feeAccount` (token account for the fee mint; for async PM swaps the fee is in the stablecoin), `platformFeeBps`, `platformFeeMode`.
- `predictionMarketSlippageBps` (u16 or `auto`).
- `predictionMarketInitPayer`: pays market init if the market is uninitialized. **Cannot be combined with `sponsor`.** So with sponsorship, only trade markets that are already initialized (`isInitialized`; the dossier saw 3,160 of 4,000 catalog markets initialized). Response `initPredictionMarketCost` (lamports) is set only if the tx would initialize.
- Response `isNativePredictionMarketOutput: true` iff the output is a World outcome mint.
- `destinationWallet` / `destinationTokenAccount` / `outputCloseAuthority`: route proceeds elsewhere. Useful to send exit proceeds straight toward the privacy rail.
- Token-2022 outcome mints must use `/order` (not `/intent`). Dossier, VERIFIED.

### 2.5 Rent / SOL for a fresh alias
- **With DFlow `sponsor`: alias needs 0 SOL.** The sponsor pays tx fee + token-account creation (outcome-token ATA and CASH/USDC ATAs).
- Whether the sponsor also funds the **user-settings PDA** (113 B = **1,224,280 lamports**, created via `create_user_settings_idempotent` in trades) is **UNVERIFIED**. Test on day 1.
- If not, prepend a relayer→alias transfer or fund the alias with ~0.002 SOL from the rail.
- Size estimates at current rent ((bytes+128)×5,080):
  - Token-2022 outcome ATA (~170 B): ≈1.51m lamports.
  - CASH ATA: similar.
  - user settings: 1.22m.
  - **Total ≈0.004 SOL** worst case.
- World support says first buy in a market takes a "**refundable rent deposit**" (UNVERIFIED, third-party quote).
- Self-serve `split`/`merge` (no DFlow) needs ~0.05 SOL per the Chainstack scripts, since the user pays everything (VERIFIED: selfserve/README.md).

### 2.6 Fees and our revenue
- Protocol: "The Foundation does not currently charge fees… reserves the right". VERIFIED (World ToS bundle).
- Effective cost = maker spread + integrator platform fee (DFlow `fill_order.platform_fee_ubps`), set by whoever builds the tx.
  - Observed: 2.16% in one decoded trade.
  - World's open endpoint (Sept) followed `feeBps ≈ 800 × (1 − price)` (~7.9% on long shots, ~0.03% near-certain).
  - One trade paid 10.87%.
  - VERIFIED (dossier reference.md, worked decode + 2026-09-11 correction).
- **Ours:** DFlow `platformFeeScale` + `feeAccount` on World swaps (VERIFIED param). World's app also charges a CASH `sponsorFee` to cover gas; we would set our own via the platform fee.
- Payout: no claim fee, operator-pushed (dossier). Exit before resolution: maker quote (spread).

### 2.7 Auth, KYC, geo
- **KYC:** "World does not require KYC, but trading is not permitted from certain restricted jurisdictions." UNVERIFIED (predictionmarketsbest.com quoting world.xyz/support, checked 2026-09-30).
- **Geo:** ToS restricts sanctioned territories and "the countries and territories identified on this page". The third-party list has 64 including **US, UK, Canada, France, Germany, Australia, Japan, India, UAE** (UNVERIFIED list). World's `check-jurisdiction` returned **403 to our India egress** (VERIFIED, behaviour only).
  - ToS forbids using the Services "in any manner designed to… circumvent… geoblocking".
  - As an Interface Provider **we** would own geo-restrictions and sanctions screening.
  - **Demoing World live from India is a ToS problem.** Demo from an eligible location or on recorded footage; geofence in-app.
- **Auth:** DFlow API key (server-side). World proxies need a Turnstile JWT (not for us).

### 2.8 Liquidity / volume
- DefiLlama "world": **TVL $205,467; prediction volume $5.35m (7d), $19.98m (30d)**. #2 on Solana after Closer ($6.08m 7d). https://defillama.com/protocols/prediction-market/solana, 2026-12-03.
- On-chain: 8,396 market accounts live; 70,470 user-settings PDAs (RPC, 2026-12-03).
- Early traction: >$1M daily notional and >3,000 daily traders in week one (devrels.xyz 2026-07-17, UNVERIFIED).

### 2.9 Step-by-step: alias wallet trades on World

**Path A (primary, needs a DFlow prod key):**
1. **Discover markets.**
   - Option 1: `getProgramAccounts(prediCt, {dataSize: 320})`, decode YES/NO mints (offsets 72/104) and start/end (ms), then fetch `m.world.xyz/<mint>` for titles and rules text.
   - Option 2: once World grants API access, use their catalog.
   - Filter to open, initialized markets.
2. **Quote + build (server-side, holds the key):** `GET https://quote-api.dflow.net/order` with header `x-api-key`. Parameters:
   - `inputMint=USDC` (EPjFW…; DFlow adds the USDC→CASH ramp), `outputMint=<YES|NO mint>`, `amount=<USDC micro>`.
   - `userPublicKey=<alias>`, `sponsor=<relayer>` (do not set `predictionMarketInitPayer`).
   - `slippageBps=…`, `predictionMarketSlippageBps=auto`.
   - `platformFeeScale=<our fee>`, `feeAccount=<our CASH/USDC token account>`.
   - Check that `isNativePredictionMarketOutput=true` and no `initPredictionMarketCost`.
3. **Sign:** alias signs in the browser; relayer (sponsor) co-signs server-side. Kora works here only if it can co-sign a DFlow-built tx where it is the sponsor/fee payer; otherwise use a minimal custom signer. Submit via our RPC; for async orders poll `GET /order-status`.
4. **Hold:** position = Token-2022 outcome tokens in the alias wallet. Note the permanent delegate on outcome mints and the CASH freeze/clawback authority.
5. **Exit early:** `GET /order inputMint=<outcome> outputMint=USDC userPublicKey=alias sponsor=relayer …`, same signing.
6. **Resolution:** the operator pushes CASH to winners (no claim). Then `GET /order inputMint=CASH outputMint=USDC sponsor=relayer` (or Jupiter gasless swap) to get USDC, then send USDC to the privacy rail. Optionally set `destinationWallet` on exits to deliver directly to a rail deposit address.

**Path B (fallback if no key by ~Dec 6): permissionless on-chain.**
- `split` USDC→CASH→YES+NO, keep the leg we want, and **sell the other leg on a Manifest book** that World's router fills (Chainstack limit-order repo).
- Or show a mocked quote with real `split`/`merge` on mainnet.
- Directional fills depend on Manifest liquidity and router behaviour, so it is a weak demo. UNVERIFIED feasibility.

**Path C (ask):** World "request API access" as an Interface Provider. World's own `/order` is already gasless with a sponsor fee, which is exactly our UX.

Effort: Path A ≈1.5 days once keyed (market discovery 0.5, order/sign/submit 0.5, exit + CASH→USDC 0.5).

**Day-1 actions (no wallet needed):**
1. Submit the DFlow key form and the World access form. Mention the hackathon, "interface provider", sponsor + platform fee usage.
2. Ask DFlow whether World routing needs extra enablement on the key, and whether the sponsor also pays the user-settings PDA.

---

## 3. Parked venues ("later")

| Venue | One-line status (from earlier pass, 2026-12-03) | Later? |
|---|---|---|
| Jupiter Perps | REST `perps-api.jup.ag/v2`, keyless. Tx fee payer = owner and Jupiter pre-signs, so the alias needs ~0.0015 SOL rent (1,488,440 lamports) + fees. $10 min collateral; no builder-fee param. $678m/24h | later |
| GMTrade (GMX-Solana) | `@gmsol-labs/gmsol-sdk` 0.11.0; keeper-executed; owner pays order rent + ≥300k execution lamports (UNVERIFIED); builder fees supported. $166m/24h | later |
| Velocity (ex-Drift) | `@velocity-exchange/sdk` 0.27.0; USDT-settled; Swift signed orders; builder codes ≤1%. ~$0.16m/24h | later |
| Imperial | On-chain RFQ perps, **invite-code** early access, builder codes ≤10 bps. $21.9m/24h | later |
| Jupiter Prediction API | `api.jup.ag/prediction/v1` (beta); Polymarket/Kalshi + Forecast 5/15m; **US/KR IPs blocked**; `/orders` tx owner-fee-paid + Jupiter pre-signed (alias needs SOL); $5 min; no builder fee. $5.76m/30d | later (strong v2 candidate) |
| pm-AMM ($PREDICT) | `@pm-amm/sdk` 0.2.0, program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`; permissionless markets, manual resolver, fully relayer-payable; 13 mainnet markets | later / demo fallback |
| DFlow Kalshi tokens | Proof KYC per wallet; breaks alias privacy | no |
| Closer | ToS: no API, bots not permitted | no |

---

## 4. Relayer (Kora) notes for these two venues
- Kora v3.0.0 (2026-11-25), TS `@solana/kora` 0.3.0. Repo https://github.com/solana-foundation/kora.
- Add to `allowed_programs`:
  - Phoenix `EtrnLz…`, Ember `EMBERp…`, Flight `F1ight…`.
  - DFlow `DF1ow…`, prediCt `prediCt…`, JanusFI/BisonFI.
  - Token, Token-2022, ATA, System, ComputeBudget.
  - Possibly Manifest and AMM programs used in the DFlow CASH ramp. That makes DFlow-routed txs hard to allowlist tightly; consider a custom signer for World.
- Bound spend with `max_allowed_lamports` (≥ ~0.01 SOL for Phoenix registration). Guard account creation with the `create_account_only_via` plugin. VERIFIED: kora.toml + plugin source.
- Kora only signs txs where it is fee payer and that nobody else has pre-signed with a conflicting fee payer.
  - Phoenix: we build the tx, so this is fine.
  - DFlow `sponsor`: DFlow builds the tx with our sponsor as signer. Should work if Kora's validator accepts the program set; UNVERIFIED.
- Privacy: one shared sponsor/fee payer for all aliases makes "relayer paid" non-identifying beyond "uses our app". Avoid separate relayer→alias SOL transfers right after rail withdrawals.

---

## 5. Open questions to resolve on day 1
1. Phoenix: does trader-account rent return to `funding_key` (relayer) on close? What are the stop-loss and conditional-orders account sizes? Is there a max Flight builder bps? How many API-onboardings per builder/IP?
2. Phoenix: confirm the deposit tx works with fee payer = relayer and alias as the only other signer (one $5 test once wallets are allowed).
3. DFlow: key turnaround; is World routing enabled on new keys? Does `sponsor` cover the user-settings PDA? Is there any DFlow geo/KYC gate on World swaps (equities are US-geofenced; World unknown)?
4. World: will they grant Interface-Provider API access (catalog + gasless `/order`) for a hackathon? India geo-restriction means demo logistics must avoid IN egress.
