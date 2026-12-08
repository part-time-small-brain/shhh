# @shhh/scripts

Ops CLIs for the mainnet pool, built on `@shhh/sdk`. Every command only simulates (and prints the account after) unless `--send` is passed. Env: `RPC_URL`, `KEYPAIR`, optional `WS_URL`.

- `pnpm admin <command>`: register-trader (Phoenix co-signs through its onboarding API; run before init), init, fee, flat fees, caps, pause, fund and close insurance, claim fees, set admin, status. `KEYPAIR` is the admin (any funder for `fund-insurance`).
- `pnpm user <command>`: open, deposit, order, close, withdraw, status for one alias, for the mainnet smoke test and the liquidator's user account. `KEYPAIR` is the alias and pays its own fees, so never use a wallet you care to keep private.
