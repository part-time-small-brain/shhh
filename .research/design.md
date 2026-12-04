# Design

Working name: nameless (rename later). Date: 2026-12-03.

## One line

Keep your own wallet. Pick the privacy rail you trust. Trade Phoenix perps and World prediction markets from an account nobody can tie to you.

## Why Solana

- Several privacy rails are live on mainnet with relayed withdrawals to any address: Privacy Cash (~$1.5M TVL, ~590 tx/day), Cloak, Umbra/Nimbus. Helius Privacy Rings launched 2026-11-10.
- Rails differ in trust model, crowd size, fees and screening, and they can pause (Privacy Cash paused deposits 2026-11-04..07). Letting the user pick, and switch, is the product.
- Phoenix is an on-chain order book that accepts a separate fee and rent payer, so an alias with zero SOL can trade 115 markets.
- Fees are fractions of a cent, so splitting funding into several transfers and rotating aliases is cheap.

## Principles

1. We deploy no program and never hold funds. Client plus a fee sponsor only.
2. Hide who, not what. Alias positions are public; ownership is not.
3. The app refuses actions that link the main wallet to an alias.
4. Show the user what the chain sees and how big their crowd is, honestly.

## Architecture

```text
BROWSER (all keys stay here)
  Main wallet W ──signMessage──▶ Alias vault
                                   alias_i = ed25519(HKDF(sig_W("<origin> alias v1"), "venue:market:i"))
                                   sign twice on first use, refuse non-deterministic signers
                                   key exportable, encrypted in IndexedDB
  Rail registry ─ PrivacyCash | Cloak | Umbra* | Helius Rings | Houdini* (route rail)   (* if access/time)
  Orchestrator ─ fundAlias / exitAlias: round amounts, split 2-3, random delay,
                 resume from IndexedDB, rail refused or paused -> offer another rail
  Privacy guard ─ linter: refuse any tx where W pays, signs, funds, receives a refund or shares a bundle with an alias
                  score: crowd-size bits vs the chain, checklist vs operators
  Venues ─ Phoenix (@ellipsis-labs/rise) | World (DFlow /order) | pm-AMM (fallback)
  Terminal UI ─ rail picker, markets, order ticket, positions, "what the chain sees" panel

BACKEND (thin, stores nothing about users)
  Sponsor: Kora v3, fee payer + rent for alias txs, program allowlist, per-tx lamport cap
  DFlow proxy: holds x-api-key, calls /order with sponsor + platformFeeScale + feeAccount
  Screening: Range check of W before deposit. Geofence
  Two RPC contexts: one for W, one for aliases
```

### Interfaces

```ts
interface RailAdapter {
  info: RailInfo
  isAvailable(): Promise<{ ok: boolean; reason?: string }>
  open(signer: RailSigner): Promise<RailSession>
}

interface RailSession {
  quote(req: { op: 'deposit' | 'withdraw' | 'route'; token: 'USDC' | 'SOL'; amount: bigint; to?: string }): Promise<FeeQuote>
  deposit?(req: { token: 'USDC' | 'SOL'; amount: bigint; ref?: string }): Promise<OpHandle>
  balance?(): Promise<Partial<Record<'USDC' | 'SOL', bigint>>>
  withdrawTo(req: { token: 'USDC' | 'SOL'; amount: bigint; to: string; ref?: string }): Promise<OpHandle>
  status(op: OpHandle): Promise<OpStatus>
}

interface RailInfo {
  id: string
  kind: 'pool' | 'route'
  trust: 'zk' | 'zk+tee-attesters' | 'tee' | 'custodial-route'
  hides: { link: boolean; amount: boolean; token: boolean }
  relayerPaysWithdraw: boolean
  fees: string
  anonymitySet: { tvlUsd: number; txPerDay: number; asOf: string }
  screening: string
}

interface VenueAdapter {
  id: 'phoenix' | 'world' | 'pm-amm'
  kind: 'perps' | 'prediction'
  markets(): Promise<Market[]>
  ensureAccount(alias: string): Promise<Tx[]>
  fund?(alias: string, usdc: bigint): Promise<Tx[]>
  buildOrder(alias: string, o: OrderReq): Promise<Tx[]>
  positions(alias: string): Promise<Position[]>
  close(alias: string, p: Position): Promise<Tx[]>
  defund?(alias: string, usdc: bigint): Promise<Tx[]>
}
```

Full adapter notes and SDK mapping: `privacy-rails.md` §6.

### Rails at launch

| Rail | Picker label | Fee | Min | Effort |
|---|---|---|---|---|
| Privacy Cash | Unlinkable, biggest crowd | 0.35% + 0.006 SOL (~0.4 USDC) | 2 USDC | ~1 day |
| Cloak | Unlinkable, small crowd, fastest proofs | 0.3% + 0.45 USDC | 1 USDC | ~0.5 day |
| Umbra / Nimbus | Unlinkable, strongest in-pool privacy, TEE attesters | ~0.1% (unverified) | ? | ~1.5-2 days, gateway token by email |
| Helius Privacy Rings (Default Ring) | Hides how much moves inside the ring, not who. Opt-in every funding, score red | Solana fee + 5,000 lamports forester fee | ? | ~1 day (`@heliuslabs/spr`, devnet + localnet available) |

Crowd size per rail in the picker comes from Shielded Sol's free API (`GET https://www.shieldedsol.com/api/v1/protocols`, no key, CORS open; ids `privacy-cash`, `cloak`, `umbra`, `helius-rings`; per-asset pool balances; history at `/api/v1/history/protocol?protocol=<name>&range=30d`). The sponsor backend fetches and caches it so the browser never calls a third party. Snapshot 2026-12-04: Privacy Cash $1.55M (USDC pool $840K), Helius Rings $520K (USDC $277K), Umbra $329K (V2 USDC $100K), Cloak $3.5K (USDC $1.8K).

### Helius

Default Ring (live since 2026-11-10) encrypts asset and amount inside the ring; sender and recipient stay public, and deposits from or withdrawals to public balances show the amount. So it hides neither who nor, at the edges, how much. Venues take public USDC, so every alias deposit and withdrawal is an edge.

| Role | What the user gets | Ships |
|---|---|---|
| Confidential rail | W → Rings → private transfer to alias. Picker label "hides how much moves inside the ring, not who". Opt-in every funding, score red | hackathon |
| Anonymous rail | Custom anonymous Ring (relayer-submitted, sender and recipient private) plugs into the same adapter as a full unlinking rail | when Helius ships it (in audit, Q4 2026 target) or grants early access (checks A5) |
| Infrastructure | Separate Helius RPC keys for W and alias traffic; Enhanced Transactions API to count rail-pool deposits for the privacy score; priority fee API for the one app-wide fee policy; Sender for landing alias txs | hackathon |

Rejected: a "hidden reserve" in Rings. The alias's deposits into and withdrawals from the ring are public, so its reserve is just deposits minus withdrawals.

Proving: Helius proves server-side by default and sees the plaintext. Use local proving (`helius-labs/privacy-ring-web-sdk`) if browser time is acceptable; otherwise list it in the operator checklist.

Registry: each address registers once in the Ring User Registry. The alias registers itself (alias signs, sponsor pays), never W.

### Venues at launch

| Venue | Status | Alias needs SOL? | Our revenue | Blocker |
|---|---|---|---|---|
| Phoenix perps | ready | no: sponsor pays register (~0.0084 SOL at maxPositions 32), deposit ATA (0.0015 SOL), fees | Flight builder bps, referral | ToS geoblocks US/CA/UK. Registration needs Phoenix API co-sign |
| World prediction markets | blocked on DFlow prod key or World access | no: DFlow `sponsor` pays fees and ATAs | `platformFeeScale` | Geoblocks incl. India. Sponsor only for initialized markets |
| pm-AMM (fallback) | ready, permissionless | no | | thin liquidity |

### Gas: sponsor vs rail SOL

| Option | Privacy | UX |
|---|---|---|
| Kora sponsor pays fees and rent (default) | marks the alias as "an app user"; does not link it to W | alias never holds SOL |
| Rail withdraws a small SOL amount to the alias | no app marker | extra rail fee (~0.006 SOL), alias pays its own rent |

Builder codes on Phoenix mark app users anyway, so the sponsor is the default. Never top up an alias from W.

## Flows

1. Onboard: connect W → geofence + Range screen → sign alias message twice → rail picker.
2. Shield: W deposits a round amount (presets, no max) into the chosen rail. Public and labelled.
3. Fund alias: at the privacy level the user picks (below), `withdrawTo(alias)` in round chunks that differ from the deposit. Rail relayer pays. Fee, time and score shown before confirm.
4. Trade: venue builds tx, alias signs, Kora co-signs as fee payer, sent on the alias RPC.
5. Exit: venue defund → alias USDC → `rail.open(alias).deposit` → wait → `withdrawTo(dest)`. Red block if dest is W, any session address or W's funder. No default destination.

## Privacy levels

The user picks; the app never forces a wait. Chunk count and spacing set fee, time and score. The first chunk lands right away so the trade can open; later chunks top up the alias while the tab is open.

| Level | Chunks | Spacing | Extra |
|---|---|---|---|
| Fast | 1 | none | round amount, funds only part of the deposit |
| Balanced | 3 | a few minutes, random | round sizes |
| Max | 5 | spread over hours (tab open or come back) | asset hop inside the rail (SOL in, USDC out) |

Fees per withdrawal: Privacy Cash 0.35% + 0.006 SOL (~$0.41), Cloak 0.3% + 0.45 USDC. The percentage is the same however many chunks; each extra chunk adds the fixed part. One way, Privacy Cash:

| Amount | Fast | Balanced | Max |
|---|---|---|---|
| $100 | $0.76 (0.8%) | $1.58 (1.6%) | $2.40 (2.4%) |
| $1,000 | $3.91 (0.4%) | $4.73 (0.5%) | $5.55 (0.6%) |
| $10,000 | $35.41 (0.35%) | $36.23 (0.36%) | $37.05 (0.37%) |

Exit through the rail costs about the same again. Chunks only fight amount matching; spacing fights timing. Small amounts already blend into many deposits, so the app suggests fewer chunks for them.

## Privacy score

- Vs the chain: `bits = log2(#deposits in pool(token) with amount >= w in [now-30d, now-10min])`, minus penalties: fund < 1h after own deposit (-4), < 24h (-2), amount within fee of own deposit or non-round (0), same token no swap (-1), destination W/session/funder (RED), W as payer (RED). Green >= 7, yellow 4-7, red < 4.
- Vs operators: checklist (relayer/indexer sees IP, proof local, venue KYC, separate RPC, our logs: none).
- "What the chain sees" next to every step.

Details: `threat-model.md` §7.3.

## Honest limits

1. Hides who, not what: alias positions, size, PnL and liquidation price are public.
2. W's deposit into a privacy pool is public and labelled by analytics firms.
3. Crowds are small. Big size needs time and splitting.
4. Relayers, indexers and RPCs see metadata (IP).
5. One mistake links the alias's full history. Rotate aliases.
6. Not for evading the law: screening, geofence, no MNPI. Disclosure export on request.
7. Hackathon build, unaudited.

## Plan (to 2026-12-08 16:00 ET)

| Day | Work | Exit check |
|---|---|---|
| D0 Dec 3 | Send DFlow key form, World access form, Umbra token email. Test budget ~$50-100 | forms sent |
| D1 Dec 4 | Mainnet checks in `checks.md` | go/no-go per rail and venue |
| D2 Dec 5 | Alias vault, rail registry (Privacy Cash + Cloak), orchestrator, guard, Phoenix adapter | Phoenix round trip from the UI |
| D3 Dec 6 | World via DFlow if keyed by noon, else pm-AMM. Exit flow. Helius Rings confidential rail (devnet first, then mainnet). Umbra if token arrived | prediction-market round trip |
| D4 Dec 7 | Rail picker, score, "what the chain sees". Mainnet E2E with real funds. Record demo | demo cut |
| D5 Dec 8 | Write-up, video, submit by ~noon ET | submitted |
