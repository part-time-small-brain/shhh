# nameless

[![ci](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml)

Private perps on Solana. Fund through a privacy rail, trade Phoenix perps from a shared pool. Nobody can tie your trades to your wallet, and Phoenix's order book shows one trader: the pool.

Status: in development for the Solana Perps and Prediction Markets hackathon. Nothing is live yet. Not audited.

## How it works

1. Connect your wallet. Your browser checks it against OFAC's sanctioned Solana addresses, a list pinned in the app and refreshed before each deploy ([`packages/core`](packages/core/README.md)), so none of our servers sees it. It then derives a private account (alias) from one signature, signed twice.
2. Pick a rail (Privacy Cash or Cloak) and a privacy level and see its fees, timing and privacy score. The rail pays the alias round amounts from its shared pool, so there is no direct on-chain link to your wallet; amounts and timing can still narrow it, and the score says by how much. Cloak itself learns which wallet funded which alias, and its pool is small, so its scores are mostly red.
3. The alias deposits into the pool program and trades Phoenix perps (SOL, BTC). All pool trades go through one Phoenix account. Fees and rent are sponsored; the alias holds SOL only to pay its own deposit into Privacy Cash on exit.
4. Withdraw from the pool, then exit through Privacy Cash or Cloak to a fresh wallet, or straight to it (that links the alias to the wallet on-chain).

The pool program holds the funds. Only your alias can withdraw them, and withdrawals can't be paused.

## What stays public

- Your deposit into Privacy Cash or Cloak, labelled by analytics firms as privacy-pool exposure.
- Your alias's collateral and positions in the pool program. Who owns the alias is hidden.
- The pool's total position on Phoenix.
- The exit: your alias's deposit into the rail, or its direct transfer to the wallet you name. For a rail exit, the SOL your wallet sends through Privacy Cash so the alias can pay that deposit's fee; that step can link the two by amount and timing.

Cloak is private from the public, not from Cloak: its relay can read every note of a plan, so it learns wallet → alias, and every withdrawal's screening quote request to Cloak names both (Cloak likely passes them to its screening provider).

## Develop

See [AGENTS.md](AGENTS.md). Deploying: [deploy/README.md](deploy/README.md).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

## License

MIT
