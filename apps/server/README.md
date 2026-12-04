# @nameless/server

Kora sponsor, liquidation bot, `/crowds` (cached Shielded Sol), Range screening, geofence. Never sees alias keys. Keys come from env vars.

Liquidator: starts when `RPC_URL` and `LIQUIDATOR_KEYPAIR` (secret key as a JSON byte array) are set; optional `WS_URL`, `LIQUIDATOR_INTERVAL_MS` (default 5000). Its key needs SOL for fees and its own user account (`pnpm user open` in `scripts/`), which receives the caller half of liquidation fees. It loads user accounts with `getProgramAccounts` and follows them with `programSubscribe`, reconnecting if the stream drops. Every interval it simulates `liquidate` for each open position and sends only what the program accepts, and sends `reconcile` only when insurance, pause or an insurance position would change. Logs are JSON lines; `reconcile-failed` means every pool instruction is failing and needs a human.
