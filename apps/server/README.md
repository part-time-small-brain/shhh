# @nameless/server

Kora sponsor, liquidation bot, crowd sizes per rail vault, geofence. Never sees alias keys or the main wallet: sanctions screening runs in the web app (`sanctionsRefusal` in `packages/core`). Logs are JSON lines without IPs or aliases; IPs stay in memory for the limit windows only.

| Env | Default | Effect |
|---|---|---|
| `RPC_URL`, `WS_URL` | –, `RPC_URL` as ws | Needed by the liquidator and the crowd |
| `LIQUIDATOR_KEYPAIR` | – | Starts the liquidator (secret key as a JSON byte array) |
| `LIQUIDATOR_INTERVAL_MS` | `5000` | Liquidator tick |
| `KORA_URL`, `KORA_API_KEY` | – | Both set: starts the sponsor |
| `SPONSOR_LAMPORTS_PER_HOUR` | 0.1 SOL | Sponsor budget for everything but exits |
| `SPONSOR_EXIT_LAMPORTS_PER_HOUR` | 0.03 SOL | Separate budget for exits: `withdraw` of at least 1 USDC and reduce-only orders |
| `WEB_ORIGIN` | – | CORS origin; starts the crowd |
| `COUNTRY_HEADER` | off | Turns the geofence on (Cloudflare: `CF-IPCountry`) |
| `TRUST_PROXY` | – | `1`: client IP from the last `x-forwarded-for` hop |
| `GEOFENCE` | – | `off`: sponsor without a geofence, for development |
| `PORT` | `8787` | |

Routes: `/health` (before the geofence), `/phoenix` (Phoenix account snapshot, 10-minute cache), `/crowd?rail=`, `/sponsor` (GET `{ feePayer }`, `null` when no sponsor runs here; POST `{ transaction }` base64 → `{ signature }`).

## Liquidator

- Its key needs SOL for fees and its own user account (`pnpm user open` in `scripts/`), which receives the caller half of liquidation fees.
- Follows user accounts with `getProgramAccounts` plus `programSubscribe`, reconnecting if the stream drops.
- Each tick simulates `liquidate` for every open position and sends only what the program accepts; sends `reconcile` only when insurance, pause or an insurance position would change.
- `reconcile-failed` needs a human: every pool instruction is failing.

## Sponsor

Checks the alias's partially signed v1 transaction, then forwards it to Kora `signAndSendTransaction`. Refused unless:

| Check | Rule |
|---|---|
| Instructions | Pool `open_user`, `deposit`, `withdraw`, `place_market_order` |
| USDC account | With `open_user` only: the sdk's `createAta` for the alias's own USDC account plus `lockCloseAuthority` to the pool PDA, so the rent can't be taken back. Rails whose relayer doesn't create it (Cloak) need it |
| Sponsor | Fee payer, and rent payer only in `open_user` and that USDC account create |
| Signers | Exactly one alias |
| Policy | The sdk's transaction policy |

| Limit | Value |
|---|---|
| Requests per IP (IPv6 per /64) | 30 a minute |
| Requests per alias | 10 a minute |
| `open_user` per IP | 3 an hour |
| Exits per alias | 12 an hour |
| Exits per IP (IPv6 per /64) | 30 an hour |
| Lamports | `SPONSOR_LAMPORTS_PER_HOUR`, exits `SPONSOR_EXIT_LAMPORTS_PER_HOUR`, then 503 |

- A transaction counts as an exit only if every instruction is a `withdraw` of at least 1 USDC or a reduce-only order, so ordinary traffic that spends the main budget can't stop anyone leaving or cutting a position. Draining the exit budget still takes dozens of funded accounts across many addresses: each needs 1 USDC per withdrawal or an open position to cut, paying Phoenix taker fees on every fill. The sponsor never spends more than the two budgets added together in an hour. Empty transactions are refused.
- Limits are reserved before Kora is called and given back only when Kora refuses, so a burst can't overspend them.
- Retries until Kora is up; refuses to sponsor if Kora answers without the API key.
- Cost: about 0.0036 SOL rent per `open_user`, 0.002 SOL more with the USDC account, 0.00006 SOL per other transaction.

## Kora

```bash
cargo +1.97.1 install kora-cli --version 3.0.0 --locked
RUST_LOG=warn KORA_API_KEY=... KORA_SPONSOR_PRIVATE_KEY='[..secret bytes..]' \
  kora --config kora/kora.toml --rpc-url $RPC_URL rpc start --signers-config kora/signers.toml --port 8080
```

- Kora binds 0.0.0.0 and, with `allow_transfer` on for `open_user` rent, signs System transfers up to `max_allowed_lamports` (0.006 SOL, both rents) on its own: keep its port on a private network only this server reaches.
- `RUST_LOG=warn` because Kora logs every request at info. Turn off proxy access logs for `/sponsor` too: IP plus time matches the on-chain transaction.
- `force_sig_verify` stays off: Kora would verify before adding its own signature and refuse everything.

## Crowd

| `rail` | USDC vault | Caveat |
|---|---|---|
| `privacy-cash` | `Eedj2…` | – |
| `cloak` | `9rgTvN6…`, owned by the USDC pool's vault authority PDA | – |
| `nimbus` | `E3jzAVz…`, owned by the shielded pool PDA `2sjnjAB…` | A new Nimbus pool with another USDC account is missed |
| `magicblock` | `EgUQeWL…`, global vault owned by PDA `5inNvZh…` | Also counts deposits into private balances, which can pay out later |

- Every deposit of the last 7 days (amount, time): the vault's balance increase per transaction. Public data; the request says nothing about the user.
- No `rail` or any other: 404. 503 until the first complete read (about 3 minutes on a free Helius key). An empty list for a vault with no deposits in the window.
- Refreshes every 10 minutes.

## Geofence

With `COUNTRY_HEADER`, every route but `/health` and CORS preflights answers 451 for US, CA, GB (Phoenix's list), CU, IR, KP, SY (OFAC), `XX` (unknown), `T1` (Tor), or a missing header.

- Crimea, Donetsk and Luhansk report as UA and get through: only the web app's attestation covers them.
- Won't start with a Kora var but no `COUNTRY_HEADER` (unless `GEOFENCE=off`), or with `COUNTRY_HEADER` but no `TRUST_PROXY=1`.
- The header is only trustworthy if the server accepts traffic from the proxy alone (Cloudflare IP ranges or authenticated origin pulls).
- Withdrawals get the 451 too; funds wait in the pool, which never pauses withdrawals. The app says so before connecting.
