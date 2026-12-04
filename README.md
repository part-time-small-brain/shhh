# nameless

[![ci](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml)

Private trading on Solana. Keep your own wallet, pick the privacy rail you trust, and trade perps and prediction markets from an account nobody can tie to you.

Status: in development for the Solana Perps and Prediction Markets hackathon. Nothing is live yet. Not audited.

## How it works

1. Connect your wallet and pick a privacy rail: Privacy Cash, Cloak or Umbra.
2. Shield USDC into the rail. This step is public.
3. Your browser derives an alias wallet from a signature. The rail pays the alias from its pool, so nothing on-chain links the two.
4. Trade Phoenix perps and World prediction markets from the alias. Fees and rent are sponsored, so the alias never needs SOL from you.
5. Exit back through a rail to any address you choose.

## What stays public

- Your deposit into the rail.
- The alias's trades, positions and P&L. Only who owns the alias is hidden.

We deploy no program and never hold your funds.

## Develop

See [AGENTS.md](AGENTS.md).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

## License

MIT
