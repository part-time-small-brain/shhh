# nameless

[![ci](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml)

Private perps on Solana. Fund through a privacy rail, trade Phoenix perps from a shared pool. Nobody can tie your trades to your wallet, and Phoenix's order book shows one trader: the pool.

Status: in development for the Solana Perps and Prediction Markets hackathon. Nothing is live yet. Not audited.

## How it works

1. Connect your wallet. Your browser derives a private account (alias) from one signature, signed twice.
2. Pick a privacy level and see its fees, timing and privacy score. Privacy Cash pays the alias round amounts from its shared pool, so there is no direct on-chain link to your wallet; amounts and timing can still narrow it, and the score says by how much.
3. The alias deposits into the pool program and trades Phoenix perps (SOL, BTC). All pool trades go through one Phoenix account. Fees and rent are sponsored, so the alias never holds SOL.
4. Withdraw from the pool, or exit straight to a fresh wallet. The exit links the alias to that wallet on-chain; an exit back through Privacy Cash is next.

The pool program holds the funds. Only your alias can withdraw them, and withdrawals can't be paused.

## What stays public

- Your deposit into Privacy Cash, labelled by analytics firms as privacy-pool exposure.
- Your alias's collateral and positions in the pool program. Who owns the alias is hidden.
- The pool's total position on Phoenix.
- The exit from your alias to the wallet you name.

## Develop

See [AGENTS.md](AGENTS.md).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

## License

MIT
