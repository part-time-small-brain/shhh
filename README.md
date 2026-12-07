# nameless

[![ci](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml/badge.svg)](https://github.com/part-time-small-brain/nameless/actions/workflows/ci.yml)

Private perps on Solana. Fund through a privacy rail, trade Phoenix perps from a shared pool. No transaction ties your trades to your wallet on-chain, and Phoenix's order book shows one trader: the pool.

Status: in development for the Solana Perps and Prediction Markets hackathon. Nothing is live yet. Not audited.

User and developer docs: [`apps/docs`](apps/docs/content/docs), served at `/docs/` on the app's host.

## How it works

1. Connect your wallet. Your browser checks it against OFAC's sanctioned Solana addresses, a list pinned in the app and refreshed before each deploy ([`packages/core`](packages/core/README.md)), so none of our servers sees it. It then derives a private account (alias) from one signature, signed twice.
2. Pick a rail and a privacy level and see its fees, timing and privacy score. The rail pays the alias so there is no direct on-chain link to your wallet (Cloak: none we know of; its withdrawals carry a field we haven't decoded); amounts and timing can still narrow it, and the score says by how much.
3. The alias deposits into the pool program and trades Phoenix perps (SOL, BTC). All pool trades go through one Phoenix account. Fees and rent are sponsored; the alias holds SOL only to pay its own deposit into a rail on exit.
4. Withdraw from the pool, then exit through a rail to a fresh wallet, or straight to it (that links the alias to the wallet on-chain).

The pool program holds the funds. Only your alias can withdraw them, and withdrawals can't be paused.

## Rails

| Rail | Funding | Exit | Who learns wallet → alias | Score |
|---|---|---|---|---|
| Privacy Cash | Fast, Balanced, Max | yes | its relayer sees both sides | depends on its crowd, the largest |
| Cloak | Fast, Balanced | yes | Cloak (it reads every note of a plan) | mostly red, tiny crowd |
| Umbra (Nimbus) | Fast, Balanced, Max | yes | Umbra's context service and guardians | small crowd; off until the app is built with Umbra's gateway token |
| MagicBlock | Fast, Balanced, Max | yes | MagicBlock's API and enclave | always red: the parts add up to the deposit minus 0.1% |

Details per rail, including every host each one talks to: [`packages/rails`](packages/rails/README.md).

## What stays public

| What | Who can see it |
|---|---|
| Your wallet's deposit into a rail | everyone; analytics firms label it as privacy-pool exposure |
| The alias's collateral and positions in the pool program | everyone; who owns the alias is hidden |
| The pool's total position on Phoenix | everyone |
| The exit: the alias's deposit into a rail, or its direct transfer to the wallet you name | everyone |
| The SOL your wallet sends through Privacy Cash so the alias can pay a rail exit's fee | everyone; it can link the two by amount and timing |

## Develop

See [AGENTS.md](AGENTS.md). Deploying: [deploy/README.md](deploy/README.md).

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

## License

MIT
