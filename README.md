# shhh

[![ci](https://github.com/part-time-small-brain/shhh/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/shhh/actions/workflows/ci.yml)

Private trading on Solana. Fund a private account through a privacy rail, then trade from it without tying the trades to your wallet on-chain. Two venues are built in: perps on Phoenix, through a shared pool, and prediction markets on World. The same private account, rails and guard can carry more.

[Docs](apps/docs/content/docs) (served at `docs.shhh.markets`) · [Architecture](apps/docs/content/docs/developers/architecture.mdx) · [Security model](apps/docs/content/docs/developers/security.mdx) · [Privacy model](apps/docs/content/docs/privacy-model.mdx)

The pool program is not audited, and deposits have no cap.

## The problem

Every trade on Solana is public and tied to the wallet that made it. Anyone can follow a wallet from its exchange withdrawal to every position it opens, and copy, front-run or target it. Privacy pools exist, but nothing connects them to trading: once funds leave a pool into a wallet, that wallet is public again, and a venue's order book shows every account.

## How it works

1. **Private account.** Your wallet signs one message (twice the first time it signs in a browser, to check the signatures match). The signature becomes a private account (alias) that lives only in your browser tab (kept across a refresh; on disk until you Disconnect or open the app in a new tab). Your browser checks your wallet against OFAC's sanctioned addresses first, so none of our servers sees it.
2. **Fund through a rail.** Pick a rail and a speed (Quietly or Quickly) and see every payment, its fee, when it lands and how many deposits you blend in with before you confirm. The rail pays the private account later, in round amounts on every rail but MagicBlock, so no transaction we know of holds both sides.
3. **Trade on a venue.** Trading needs no SOL: our sponsors pay fees and rent. On the perps pool, small flat fees pay that back.
4. **Exit.** Trading money goes straight from the pool to a fresh wallet, which links that wallet to the private account. Predictions money exits through a rail, which needs a little SOL in the private account, sent by your wallet through Privacy Cash. Exits to your wallet, its funder, or anything seen this session are blocked.

A transaction guard checks every transaction the app signs: the main wallet never pays for, signs, funds or receives anything from a private account.

## Venues

| Venue | How the private account trades | What the venue sees |
|---|---|---|
| Perps on Phoenix (SOL, BTC) | Deposits into our pool program, which trades for everyone through one Phoenix account and keeps each account's collateral, positions, margin, funding and liquidations on-chain | One trader: the pool |
| Predictions on World (crypto, sports) | A second private account, from the same signature with a different key, trades YES and NO directly; its own capped sponsor co-signs only checked World and Jupiter transactions | An account it can't tie to your wallet, whose fees our sponsor pays |

The private account, rails, exit checks and transaction guard work the same for every venue. Each venue adds its own pieces: the transactions its private account signs, the checks its sponsor runs before co-signing, and, where the venue would otherwise show every account, a program like the pool.

## How Solana fits

| Piece | What it does |
|---|---|
| Pool program (`programs/pool`) | Pinocchio program that owns one Phoenix account. Only a private account can withdraw its own free collateral; withdrawals can't be paused. Every instruction that touches Phoenix reconciles with it first, so if Phoenix liquidates or auto-deleverages the pool, insurance absorbs it and users' positions don't change. Rounding always favours the pool |
| Phoenix | Perps venue, reached by CPI with the pool PDA signing. Its on-chain mark price and funding drive margin; a stale mark freezes orders and liquidations |
| Ember | Swaps USDC to Phoenix's collateral token and back inside deposits and withdrawals |
| World and Jupiter | World builds prediction market orders; Jupiter turns winnings (CASH) back into USDC |
| Kora | Two self-hosted fee payers, one per venue, behind servers that decode every transaction before it is signed |
| Privacy rails | Privacy Cash, Cloak, Umbra (Nimbus) and MagicBlock, one adapter each |
| Transaction v1 | One app-wide compute, priority fee and loaded-data policy for every transaction the app builds, so fees don't fingerprint users. Your wallet may still set its own priority fee on the deposit it signs |

## Rails

| Rail | Funding | Exit | Who learns wallet → private account |
|---|---|---|---|
| Privacy Cash | Quietly, Quickly | yes | its relayer sees both sides |
| Cloak | Quickly | yes | Cloak |
| Umbra (Nimbus) | Quietly, Quickly | yes | Umbra; off until the app is built with Umbra's gateway token |
| MagicBlock | Quietly, Quickly | yes | MagicBlock; no crowd to hide in, since the parts add up to the deposit minus 0.1% |

Every host each rail talks to: [`packages/rails`](packages/rails/README.md). It gives privacy from the public, not from the rails, our sponsors or the law.

## What stays public

| What | Who can see it |
|---|---|
| Your wallet's deposit into a rail | everyone; analytics firms label it as privacy-pool exposure |
| The private account's collateral and positions | everyone; who owns it is hidden |
| The pool's total position on Phoenix | everyone |
| The predictions account's trades on World | everyone; who owns it is hidden |
| The exit: a rail deposit, or a direct transfer to the wallet you name | everyone |

## Repo

| Path | What |
|---|---|
| `programs/pool` | Pool program (Rust, Pinocchio, `phoenix-rise`) with LiteSVM tests against Phoenix's mainnet programs |
| `testdata/vectors.json` | Program ↔ SDK contract: seeds, discriminators, errors, layouts, shared math cases |
| `packages/sdk` | Instruction builders, decoders, margin and fee math, World and Jupiter transaction checks |
| `packages/core` | Private account derivation, transaction guard, privacy planner and score, exit checks, OFAC check |
| `packages/rails` | One adapter per privacy rail |
| `apps/server` | Sponsors, liquidation bot, World proxy, crowd sizes, geofence |
| `apps/web` | Landing page and app |
| `apps/docs` | User and developer docs |
| `scripts` | Admin and smoke-test CLIs |
| `deploy` | Docker Compose stack for the API; Cloudflare Pages settings for the app and docs |

## Run it

```bash
pnpm install
pnpm -r typecheck && pnpm -r test

cargo test -p pool --lib
POOL_ADMIN=CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw cargo build-sbf --arch v3 --manifest-path programs/pool/Cargo.toml
PHOENIX_MAINNET_BPF_PROGRAMS=1 cargo test -p pool --test '*'
```

App, server and docs: [running locally](apps/docs/content/docs/developers/running-locally.mdx). Deploying: [deploy/README.md](deploy/README.md). Contributing: [AGENTS.md](AGENTS.md).

## License

MIT
