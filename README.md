# nameless

[![ci](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml)

Private perps on Solana. Fund through a privacy rail, trade Phoenix perps from a shared pool. Nobody can tie your trades to your wallet, and Phoenix's order book shows one trader: the pool.

Status: in development for the Solana Perps and Prediction Markets hackathon. Nothing is live yet. Not audited.

## How it works

1. Connect your wallet. Your browser derives an alias from one signature.
2. Pick a privacy level. Privacy Cash pays the alias from its shared pool, so nothing on-chain links your wallet to it.
3. The alias deposits into the pool program and trades Phoenix perps. All pool trades go through one Phoenix account. Fees and rent are sponsored, so the alias never needs SOL from you.
4. Withdraw from the pool and exit through Privacy Cash to any address you choose.

The pool program holds the funds. Only your alias can withdraw them, and withdrawals can't be paused.

## What stays public

- Your deposit into Privacy Cash.
- Your alias's collateral and positions in the pool program. Who owns the alias is hidden.
- The pool's total position on Phoenix.

## Develop

See [AGENTS.md](AGENTS.md).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

## License

MIT
