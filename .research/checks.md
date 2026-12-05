# Checks

Things the plan assumes but nobody has proven yet. We verify them ourselves. A human runs anything that signs or spends. Fill in Result and Date; update `design.md` / `plan.md` when a check fails.

No devnet exists for Privacy Cash, Cloak or Umbra, so rail checks use small mainnet amounts. Phoenix checks run in LiteSVM with Phoenix's mainnet programs (`rise-public/rust/litesvm-test`, `PHOENIX_MAINNET_BPF_PROGRAMS=1`) wherever possible.

## Blocking (D1)

| # | Check | How | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|---|
| C1 | Phoenix onboards a trader whose authority is our real Pool PDA | Generate the program keypair on D1 and commit its pubkey. Human runs Phoenix registration for authority = Pool PDA (`build-register-ixs` → sign as payer → `send-register-ixs`, or the `phoenix-rise` CLI `trader register`), maxPositions 128 (Phoenix requires 128 for the cross-margin trader, ~0.028 SOL rent). `RegisterTrader` doesn't need the authority to sign (`rust/ix/src/register_trader.rs`); new traders start frozen until Phoenix's onboarder enables them | trader account exists, owned by Phoenix, with market-order, deposit and withdraw enabled | ~0.03 SOL | API accepts the Pool PDA as authority: `build-register-ixs` returns RegisterTrader + delegated onboarding (Phoenix onboarder signs) for trader `3HY4tyD9YRMXqX5ykRsJ9gTYUtG3rxv6ZwDfB5KNqZdx`. Not sent yet: needs a funded payer (~0.03 SOL), command in `plan.md` | 2026-12-04 |
| C2 | Our program places a Phoenix market order by CPI signed with a PDA (`invoke_signed`) | Adapt `example-program/src/market.rs`, test in LiteSVM with Phoenix's mainnet programs | fill lands on the PDA's trader account | 0 | pass in LiteSVM: Pool PDA places market orders by CPI (`invoke_signed`), fills land on the pool's trader | 2026-12-04 |
| C3 | Program reads mark (ticks, slot) and cumulative funding from the perp asset map | `phoenix-rise-accounts` `MarkPrice` in LiteSVM, compare with the Phoenix API; watch how often the mark slot advances on mainnet for SOL and BTC when idle | values match; `MAX_MARK_AGE_SLOTS` chosen | 0 | pass in LiteSVM: mark (ticks, slot), tick size and cumulative funding read from the perp asset map by orderbook key. Mainnet SOL mark lags the current slot by 1-9 slots (3 samples, 2026-12-04), so `MAX_MARK_AGE_SLOTS` = 150 (~30 s) only trips on a real outage | 2026-12-04 |
| C5 | Alias USDC → Ember → pool's Phoenix margin and back, in one ix each, with the Pool PDA signing | `deposit_ember_then_phoenix.rs`, `withdraw_phoenix_then_ember.rs` | balances move both ways; we learn when Phoenix queues a withdrawal | 0 | pass in LiteSVM: alias USDC → pool USDC → Ember → pool Phoenix margin and back, Pool PDA signing, collateral delta credited exactly. Phoenix blocks withdrawals for `deposit_cooldown_period_in_slots` after any deposit to the pool's trader; mainnet value is 0 today (global config offset 512), the fixture uses 150. A non-zero value would let any depositor delay everyone's withdrawals | 2026-12-04 |
| C6 | Program learns the fill (base and quote lots) and the taker fee after the CPI | `place_market_order_and_log_return` pattern; fallback: read the pool trader's `base_lot_position` / `virtual_quote_lot_position` before and after | fill and fee known in the same ix; recorded whether quote lots include the fee (compare with the pool's collateral delta) | 0 | pass: fill from Phoenix return data; the quote amount includes the taker fee (buy: paid incl. fee, sell: received net of fee), so the fee is taken out of the quote and charged to collateral. Fee = change in the orderbook's `total_taker_quote_lot_fees`. Single-user open/close matches Phoenix's position and collateral to the lot | 2026-12-04 |
| C9 | Order tx fits as a v1 transaction (4,096 bytes, explicit CU and loaded-data limits) with alias + Kora signatures | build in LiteSVM and Surfpool; Kora v3 signs v1 txs and reads limits from `transactionConfig` | fits, Kora signs, lands | 0 | Partial. Kora 3.0.0 refuses v1 unless `compute_unit_limit` and `loaded_accounts_data_size_limit` are non-zero; with both set it passes Kora validation, but `solana-test-validator` 3.1.10 cannot deserialize v1. Agave 4.4.2's test validator does: pool order, deposit and withdraw land as v1 on a local mainnet fork (2026-12-04, plan.md runbook). Kora 3.0.0 signs and lands v1 pool txs (C7 run). An order tx with alias + sponsor signatures fits | 2026-12-04 |
| C10 | Pinned toolchain builds a Pinocchio 0.9.3 + `phoenix-rise =0.15.0` program for sBPFv3 and it deploys | `cargo build-sbf --arch v3` on `example-program`, `readelf` flags `0x3`, deploy to devnet | builds and deploys; else switch to the Anchor 1.2.2 fallback in `solana-programs.md` | devnet SOL | built `example-program` and `programs/pool` for sBPFv3 (e_flags 0x3, pool.so 113 KB); example's 6 LiteSVM tests pass against Phoenix mainnet programs. No devnet: Phoenix (prod `EtrnLz…` and beta `phDEV…`), its global config and Ember don't exist on devnet (checked 2026-12-04), so `init_pool` can't run there. Rehearse on a local mainnet fork (plan.md runbook), deploy straight to mainnet | 2026-12-04 |

## Rails

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| C4 | Privacy Cash: W funds the alias from the web app (Fund card, Fast, 10 USDC), steps in `rails-runbook.md` | alias holds USDC; W absent from the withdraw tx; alias never paid | ~1–2.3 USDC (fee plus leftover under the minimum) | | |
| C8 | Privacy Cash exit from the web app: W sends 0.01 SOL gas through the rail, the alias deposits USDC paying its own fee, round chunks reach a fresh wallet (`rails-runbook.md`) | lands; W absent from the alias deposit, alias absent from the payout; SOL the alias spent recorded (gas threshold is 0.005) | 0.03–0.05 SOL, ~0.5–2.2 USDC (fee plus leftover under the minimum) | | |
| R2 | Privacy Cash browser proof time and deposit→spendable lag | numbers recorded | 0 | | |
| R5 | Cloak funding from the web app, from a fresh private account (connect a main wallet never used on this origin, so its private account has no pool or USDC account; Cloak's relay doesn't create one). 1) Servers and app as `rails-runbook.md` §1–2; wait for `crowd-refreshed` with `"rail":"cloak"` in the server log. 2) Fund card: pick Cloak; Max must not be offered and "Set up for Cloak" is. Click it once: the button turns "Setting up…" and disables, then the offer disappears. Explorer on that tx: paid by the sponsor, signed only by the sponsor and the private account, the main wallet absent from its accounts; it runs `open_user`, creates the private account's USDC account and sets that account's close authority to the pool PDA (`pool` in the `scripts` admin `status` output); the USDC account's close authority reads as the pool PDA afterwards (`spl-token display <account>`). Wait at least an hour (the set-up is public and its timing narrows Cloak's tiny crowd), then type `10`, Fast, Preview: the wallet signs the plan's note-key message twice and `CLOAK_VIEWING_KEY_REGISTER` once; the preview shows one chunk, a fee of 0.45 USDC + 0.3% and a score (red expected); note the plan id. 3) "Deposit $10.00 into Cloak and start": the wallet signs one transaction (no lookup-table creation). 1–3 minutes after it lands the wallet asks to sign a `CLOAK_RELAY_REQUEST_AUTH_V1` message: approve within 5 minutes. 4) Explorer: the deposit is signed and paid by the main wallet only, the private account absent from its accounts and lookup-table accounts (`329p1x7…`, `DJMC2S5…`); the withdrawal is paid by Cloak's relay (`5nNam…`), the private account receives exactly the round amount and spends no SOL, and the main wallet appears nowhere: accounts, lookup-table accounts, and the Ed25519 instruction's 42-byte quote message. Quote field: record the 32 bytes at offset 9 of every withdrawal's quote message, and from the network tab each `/range-quote` request's `nullifier0` and `nullifier1`. Compare the field with the main wallet's bytes, the private account's, their SHA-256 and BLAKE3, and SHA-256 and BLAKE3 of the wallet combined with the nullifiers (wallet‖nullifier0‖nullifier1, nullifier0‖nullifier1‖wallet, wallet‖nullifier0), not only the wallet alone. 5) Rerun with Balanced and 5 USDC (required: the quote check needs two withdrawals from one wallet) and reload the tab before its last chunk is done: the plan resumes on Cloak, not on the picked rail. Compare the offset-9 field across the two Balanced chunks: if it is the same in both, it is derived from something constant per wallet or plan (treat it as a possible public link to the wallet until shown otherwise); if it differs, check whether it matches one of the nullifier combinations above. Record what it is. 6) "What the chain sees": yellow, naming a Cloak deposit and receipt under an hour apart. 7) Network tab: besides the RPCs and our servers, only `api.cloak.ag` and `storage.googleapis.com` (proving files, first proof only). Record both signatures, the chunk amount, the click-to-wallet-prompt time for the deposit proof, and the SOL the main wallet spent on the deposit (rent for Cloak's accounts; the app keeps 0.004 SOL) | set-up tx without the main wallet and the USDC account's close authority the pool PDA; private account holds the round amount; main wallet absent from the withdrawals, quote field identified or shown to differ per chunk and match none of the wallet combinations; private account never paid; plan resumed on Cloak | 10 USDC deposit, of which ~1–2.5 USDC (fee plus leftover) stays or is spent; ~0.003 SOL rent and fees | | |

## Sponsor

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| C7 | Kora v3 self-hosted signs our pool ixs as fee payer and rejects programs outside the allowlist | signed and rejected as expected | 0 | Pass, local mainnet fork (Kora 3.0.0, Agave 4.4.2, 2026-12-04): an alias with 0 SOL ran open_user, deposit $20, buy 0.1 SOL, close and withdraw through `apps/server` `/sponsor` → Kora `signAndSendTransaction`; sponsor paid 0.0036 SOL for open_user (rent) and 60k lamports per other tx. Kora checks inner CPI programs against `allowed_programs` too, so the list is pool, System, Token, Ember, Phoenix; `allow_transfer` is needed for open_user rent. `/sponsor` only forwards v1 txs paid by the sponsor whose top-level ixs are pool open_user/deposit/withdraw/place_market_order, with the sponsor in no account slot except open_user's payer; 3 open_user per IP per hour. Kora 401s without the API key | 2026-12-04 |
| K2 | `max_allowed_lamports` cap enforced | cap holds | 0 | Pass, local. CreateAccount funded by the fee payer: 890,880 lamports lands, 0.02 SOL refused at a 0.01 SOL cap ("Total transfer amount 20000000 exceeds maximum allowed 10000000") | 2026-12-04 |

## Mainnet (D3)

| # | Check | Pass when | Result | Date |
|---|---|---|---|---|
| M1 | Pool deployed with the program ID from C1, `init_pool` pointing at the C1 trader, caps set | accounts exist, caps readable | | |
| M2 | deposit → market order → close → withdraw with $20 | balances reconcile to the lot | | |
| M3 | Liquidation of a test alias: open 4x on a dedicated test market with no other open interest, then raise its `mm_bps` within bounds | liquidated by a third-party caller, fee paid from the user's equity, invariant holds | | |

## Privacy (before demo)

| # | Check | Pass when | Result | Date |
|---|---|---|---|---|
| G1 | Explorer review of a full round trip: W never appears in any alias or pool tx (payer, signer, refund, bundle) | none found | Local fork only, through the Compose stack: set up for Cloak, deposit 40, long 0.1 SOL, close, withdraw 20, direct exit 5: all 6 txs v1, paid by the sponsor, signed by the alias, no lookup tables, neither W nor its USDC account in accounts or token-balance owners; the chain panel agreed. Mainnet still to run | 2026-12-05 |
| G2 | Alias RPC traffic uses a different endpoint/key than W | confirmed in network tab | Local fork only: every RPC request body checked; W and its USDC account only on the owner RPC, the alias, its USDC and pool accounts only on the alias RPC, the exit destination only on the exit RPC, the sponsor got alias txs only. Mainnet still to run | 2026-12-05 |
| G3 | Web app loads zero third-party scripts | confirmed in network tab | Local, no Cloudflare in front: all scripts from the app origin plus `blob:` prover workers; hosts contacted: app, API, 3 RPCs, `api3.privacycash.org` (anonymous GETs, no wallet). Cloak hosts not reached (its SDK refuses a local RPC). Re-run on the live host behind Cloudflare | 2026-12-05 |
| G4 | Exit to W is red-blocked | blocked | Local fork: direct and rail exit refuse W, its USDC account, the sponsor, the alias and its USDC account, a token account and the pool account; a fresh wallet went through. Mainnet still to run | 2026-12-05 |

## Access

| # | Ask | Result | Date |
|---|---|---|---|
| A1 | DFlow production key (form needs Google login; else hello@dflow.net). Only needed for World, which is out of hackathon scope | form access denied on work account | 2026-12-04 |
| A2 | World API access | requested, waiting | 2026-12-04 |
| A3 | Umbra gateway token (dev@umbraprivacy.com) | | |
| A4 | Demo location outside Phoenix's geoblock (US, CA, UK) | | |
| A5 | Read Phoenix's ToS and builder terms ourselves: is a pooled PDA trader account allowed, and what applies to CPI access | | |
| A6 | Range API key with the Risk API scope (app.range.org/keys, access by request) | dropped: Range's API is institution-only; the app checks OFAC's sanctioned Solana addresses in the browser instead, so C4 no longer waits on a key | 2026-12-05 |
| A7 | Aurora / NEAR Confidential Intents partner key (every confidential 1Click quote needs one, `privacy-rails.md` §2.11) | not pursued: a NEAR partner key is backend-only, so our server would see wallet → alias; an Aurora key tags every deposit with a public referral, shrinking the crowd to nameless users. Revisit if a confidential quote takes only a user session | 2026-12-05 |
| A8 | Hinkal (`@hinkal/common` 0.4.1) as a rail (`privacy-rails.md` §2.15) | not pursued: the SDK breaks the Vite build (+2 MB gzip), signs and sends deposits itself (up to 10 prompts, unsigned path private), ignores our RPCs, loads unpinned circuits handed the spend key, and tells Hinkal owner → recipient. Revisit with a Solana-only entry, a public unsigned deposit tx, an injectable connection and pinned circuit hashes | 2026-12-05 |

## Later: Helius Privacy Rings for the v2 encrypted ledger

| # | Check | Pass when |
|---|---|---|
| H1 | `helius-labs/zolana-examples`: can our program hold collateral as a Rings private escrow and enforce margin or release conditions on encrypted amounts | yes/no, and what proof the program needs |
| H2 | Rings private transfer alias → pool and pool → alias hides the deposit and withdrawal amounts on-chain | amounts hidden in the explorer |
| C4b | Privacy Cash withdraws straight into a per-user pool deposit address | needs a deposit PDA + sweep ix |

## Later: World in the pool

| # | Check | Pass when |
|---|---|---|
| W1 | Our program calls World's `prediCt` `split` and `merge` from a PDA | pair minted to the pool, merged back to CASH |
| W2 | DFlow `/order` for a World mint: pre-signed by the maker? sync or async? instructions-only variant? | decides wrapped vs capped executor |
| W3 | DFlow async orders go through an on-chain program we can CPI | decides on-chain route |
| W4 | Resolution pays CASH to a PDA holder automatically | yes/no |
