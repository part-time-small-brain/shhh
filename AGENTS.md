# AGENTS.md

Rules for every human and AI agent working in this repo. Short on purpose. Read it fully before touching code.

## What this is

Private trading on Solana. The user keeps their own wallet, funds a browser-derived private account (alias) through a privacy rail (Privacy Cash, Cloak, Umbra or MagicBlock) so no direct on-chain link ties the two (amounts and timing can still narrow it), and trades from the alias on a venue. Two venues today:

- Perps on Phoenix: the alias deposits into our pool program, which trades through its single Phoenix account. The program holds the funds; no admin or keeper action can move them. The upgrade authority could, and the app says so.
- Prediction markets on World: a second, separate alias trades World's markets directly, sponsored by its own capped signer.

The alias, rails, exit checks and guard are the same for every venue; each venue adds its own signing, sponsor checks and, where needed, a program like the pool.

Public docs live in `apps/docs`. Local notes and research go in gitignored `.docs/` and `.research/`.

## Layout

Each folder has a README saying what goes there.

| Path | What | Lang |
|---|---|---|
| `programs/pool` | Pool program: UserAccount per alias, margin, fees, funding, liquidation, insurance, Phoenix CPI | Rust, Pinocchio 0.9.3, `phoenix-rise` 0.15.0 |
| `testdata/` | Cross-language vectors (PDAs, encodings, margin cases). Rust and TS both test against them | JSON |
| `packages/sdk` | Pool PDAs, instruction builders, account decoders, error codes, Phoenix account snapshot, v1 transaction policy, World and Jupiter transaction checks | TypeScript |
| `packages/core` | Alias derivation (perps and predictions), tx guard, privacy level planner, privacy score, OFAC address check | TypeScript |
| `packages/rails` | One adapter per privacy rail behind `RailAdapter` | TypeScript |
| `apps/server` | Kora sponsor, liquidation bot, cached crowd sizes, geofence, World predictions proxy and sponsor, monitor with webhook alerts | TypeScript, Node |
| `apps/web` | Trading app | TypeScript, React, Vite |
| `deploy` | API: Docker Compose stack on a Windows host (Caddy behind a Cloudflare tunnel, server, monitor, Kora on a private network, Dozzle logs behind Cloudflare Access, secrets from Infisical), redeployed by `autodeploy.ps1`. Web and docs: Cloudflare Pages settings | Docker |
| `scripts` | Ops CLIs: admin (init incl. SOL/BTC markets, fee, caps, pause, insurance, fee claims) and one-alias user flow for smoke tests | TypeScript, Node |

## Commands

```bash
pnpm install
pnpm -r typecheck
pnpm -r test

cargo test -p pool --lib
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all
POOL_ADMIN=CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw cargo build-sbf --arch v3 --manifest-path programs/pool/Cargo.toml
PHOENIX_MAINNET_BPF_PROGRAMS=1 cargo test -p pool --test '*'
```

The integration tests load `target/deploy/pool.so` (build it first, with `POOL_ADMIN` set to the LiteSVM fixture payer as above; mainnet builds set the real admin: that fixture key is public, so never deploy a `.so` built with it, and run `admin init` in the same session as the deploy) and fetch Phoenix's mainnet programs, so they run locally only. CI runs the unit tests. The tests set Phoenix's deposit cooldown to mainnet's value (0 slots).

Toolchain: Node 24, pnpm, Rust 1.95, Solana CLI 4.x with `cargo build-sbf --arch v3`. Program tests run in LiteSVM against Phoenix's mainnet programs (see `Ellipsis-Labs/rise-public/rust/litesvm-test`).

## Code rules

- Simplest code that works. If a reviewer needs a minute to follow it, rewrite it.
- No comments. Only exception: one short line where another agent or reviewer would otherwise make a mistake (a unit, a non-obvious invariant, an external quirk). If code needs explaining, rename or restructure it instead. Delete every comment you added before showing a diff.
- Small files with one job. Match the neighbouring file's structure and naming.
- Reuse before adding. No new dependency, abstraction, util or file without a concrete second use.
- No speculative features, flags or config. Build only agreed scope; public docs describe current behaviour.
- Read the code and the docs before changing behaviour. Never assume an SDK method exists: check the package source, its docs or the program IDL.
- Every behaviour change ships with a test that fails before and passes after.
- Tests exist to break things: wrong signer, wrong fee payer, main wallet leaking into an alias tx, amount rounding, rail refusal, replays, resume after reload. Don't write tests that only confirm the happy path or a getter.
- Leave no dead code, `TODO`, commented-out code, debug logs or unused exports.

## Privacy rules (non-negotiable)

1. The main wallet never pays for, signs, funds, receives a refund from, or shares a transaction or Jito bundle with an alias. The guard in `packages/core` enforces this on every transaction, with tests.
2. Alias keys are derived in the browser from a domain-bound signature and never leave it, except when the user explicitly exports one. No server ever sees an alias key. The app keeps them as non-extractable keys in IndexedDB, found through the tab's sessionStorage, so a refresh stays connected; they stay on disk until Disconnect or the app opens in a tab without that session.
3. Only rails with `hides.link = true` can fund an alias. Rails that hide only amounts are shown with that label and blocked for funding.
4. Never default a withdrawal recipient. Exits to any address seen this session or the main wallet's funder are blocked. The main wallet can be paid through a rail, with a line saying amounts and timing can match it, never straight from the pool.
5. The user picks a speed (Quietly or Quickly; `max` and `fast` in code) and sees its fee, time and privacy score before confirming. Every speed of a pool rail funds round amounts that differ from the deposit. A route rail (no balance, the deposit passes through, e.g. MagicBlock) can't: it stays on offer because the user decides, its parts are round, and its copy says before confirming that the parts add up to the deposit minus fees and that every speed shows no crowd. Funding and exits have a "Max" button. An exit leaves nothing in a pool rail, and its copy says what arrives can be matched to what was sent.
6. One app-wide policy for compute price, compute limit and Jito tips. No memos, names or referrers tied to a user.
7. Alias traffic uses its own RPC context. The web app loads zero third-party scripts.
8. The sponsor only pays fees and rent, for allowlisted programs, under a per-transaction lamport cap; the pool's flat fees pay it back. It also sells a private account the SOL one rail exit needs, for USDC in the same transaction (`buyGas`). The separate predictions sponsor is paid back by a fee on each trade (in World's quote, in CASH) and each swap (USDC); set-ups, buys and sales too small to pay it are capped per address and in total per hour. The liquidation bot only calls `liquidate`, the permissionless `reconcile`, and `close_account` on accounts that never deposited, 7 days after opening, rent to the rent receiver. Neither can move user funds.
9. We never help a user get around a venue's or rail's geoblock or screening. Copy says "privacy from the public", never "untraceable" or "anonymous".
10. The privacy score tells the truth, including when the answer is bad.

## Program rules (non-negotiable)

1. Only the alias that owns a UserAccount can withdraw from it, and only free collateral at the current mark. No admin or keeper action moves user funds. The upgrade authority could; it is one disclosed key and the UI says so.
2. Withdrawals can never be paused. Admin can only set caps, pause new orders and deposits (never unpause while insurance is negative), add a market within the fixed bounds in `programs/pool/src/instructions/set_config.rs`, disable a market, set flat fees within the ceilings there and the rent receiver, and hand the admin role to a key that co-signs. Existing market params never change. Deposits and `fund_insurance` stop while Phoenix's deposit cooldown is non-zero, so no deposit can delay withdrawals.
3. Margin, PnL and funding use Phoenix's on-chain mark price and cumulative funding for that market, never a client-supplied price. A mark older than `MAX_MARK_AGE_SLOTS` rejects orders, liquidations, and withdrawals by users with open positions. Users with no open position can always withdraw, unless Phoenix itself blocks the pool's withdrawals (its own marks stale, or the price of any spot asset someone sent the pool's trader).
4. Phoenix taker fees on every fill are debited from the user's collateral. Bad debt is written off against `insurance`; insurance below zero pauses new orders and deposits, and each withdrawal then pays what is asked but debits `ceil(amount × total_collateral / (total_collateral + insurance))` plus `withdraw_fee`, so every leaver takes a share of the deficit in proportion to collateral (open PnL isn't counted) instead of leaving it to whoever withdraws last. Margin added during a deficit is shared the same way.
5. Integer math in Phoenix lots and ticks, checked arithmetic, overflow errors, never wraps. Rounding always favours the pool: user credits round down, user debits round up.
6. Every order updates the user's position from the actual Phoenix fill, not the requested size or price. `reduce_only` applies to the user's position and is never forwarded to Phoenix.
7. Invariant, tested with random sequences including simulated ADL: pool Phoenix equity == Σ user equity + insurance (balance and positions) + protocol fees, exactly.
8. Every instruction that touches Phoenix starts with `phoenix::sync` (absorb anything Phoenix did to the pool into insurance) and ends with `phoenix::finish` (record Phoenix's state). Never trade on unreconciled books.
9. Every CPI uses the PDA seeds in `testdata/vectors.json`; every account passed in is checked (owner, key, seeds) before use.
10. A change to accounts, instructions, errors or margin math updates `testdata/vectors.json` and `packages/sdk` in the same PR.

## Review cycle (every change, no exceptions)

Tests prove behaviour. They don't prove the code should exist. After writing, read every line of the diff and ask:
- Does this line need to exist? If removing it breaks nothing that matters, remove it.
- Is there a simpler way: fewer branches, fewer types, fewer files, reuse instead of a new helper?
- Does every test try to break something real? Delete tests that only restate the code.
- Would a new teammate understand it in one read? If not, rename or restructure.
- Could this change link a main wallet to an alias? Check every signer, fee payer, refund destination and network call.

Then get a fresh-context review of the whole package with the same questions. Fix everything it finds before moving on.

## Docs rules

- Same bar as code: short, decisive, for a purpose. Tables and bullets over prose. No filler, no repeating other docs; link instead.
- README and any public docs describe current behaviour. Change code and its doc in the same change.
- Local notes and research go in gitignored `.docs/` and `.research/`. Never publish either through generated docs, build contexts or the repo.

## Safety

- Never push to `main`, and never force-push. Work on a branch in its own worktree (`.worktrees/<name>`), commit with Conventional Commits, and open a PR to `main` (`--assignee @me`). Merge only after a fresh-context review, and only when a maintainer merges or says an agent may.
- Never create remotes or change repo settings. A human does that.
- Never sign transactions, spend funds or deploy. Program tests run in LiteSVM; the rails have no devnet, so rail checks and every mainnet step are run by a human from the exact command the agent prepares.
- No secrets in the repo. Keys (DFlow, Helius, Kora signer) come from env vars. Never read `.env*` files.

## Before you say "done"

- Run the commands above for every package you touched. Say what you ran and what you didn't.
- Re-read your own diff as a hostile reviewer: bugs, edge cases, rounding, failure paths, wallet-to-alias leaks, anything not needed.
- Keep the diff minimal. Don't reformat, rename or "improve" code you weren't asked to touch.
