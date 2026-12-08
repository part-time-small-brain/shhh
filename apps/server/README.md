# @shhh/server

Kora sponsor, liquidation bot, crowd sizes per rail vault, geofence, and the World predictions proxy with its own sponsor. Never sees alias keys or the main wallet: sanctions screening runs in the web app (`sanctionsRefusal` in `packages/core`). Logs are JSON lines without IPs or aliases; IPs stay in memory for the limit windows only.

| Env | Default | Effect |
|---|---|---|
| `RPC_URL`, `WS_URL` | –, `RPC_URL` as ws | Needed by the liquidator and the crowd |
| `LIQUIDATOR_KEYPAIR` | – | Starts the liquidator (secret key as a JSON byte array) |
| `LIQUIDATOR_INTERVAL_MS` | `5000` | Liquidator tick |
| `KORA_URL`, `KORA_API_KEY` | – | Both set: starts the sponsor |
| `KORA_WORLD_URL`, `KORA_API_KEY`, `WORLD_API_KEY`, `RPC_URL` | – | All set: starts [Predictions](#predictions) with its own Kora |
| `JUPITER_API_KEY` | keyless | Jupiter key for USDC ↔ CASH swaps; keyless allows 0.5 requests a second for the whole server |
| `SPONSOR_LOW_BALANCE_LAMPORTS` | 0.5 SOL | Logs `sponsor-balance-low` every 5 minutes while the sponsor holds less (needs `RPC_URL`) |
| `WEB_ORIGIN` | – | CORS origin; starts the crowd |
| `COUNTRY_HEADER` | off | Turns the geofence on (Cloudflare: `CF-IPCountry`) |
| `TRUST_PROXY` | – | `1`: client IP from the last `x-forwarded-for` hop |
| `GEOFENCE` | – | `off`: sponsor without a geofence, for development |
| `PORT` | `8787` | |
| `ALERT_WEBHOOK_URL`, `HEALTH_URL`, `LIQUIDATOR_HEALTH_URL`, `SPONSOR_ADDRESS`, `PREDICTIONS_SPONSOR_ADDRESS`, `LIQUIDATOR_ADDRESS`, `MONITOR_STATE_FILE` | – | [Monitor](#monitor) only. Without `ALERT_WEBHOOK_URL` alerts are only logged; without `MONITOR_STATE_FILE` open alerts are kept in memory only; any other unset one skips its check |

Routes: `/health` (before the geofence; 503 with `down` when Kora or the liquidator has been silent for 3 minutes), `/phoenix` (Phoenix account snapshot, 10-minute cache), `/candles?symbol=` (SOL or BTC, 24 h of 15-minute Phoenix candles, 30-second cache, so Phoenix never sees a visitor's IP), `/tvl` (each rail's USDC pool in dollars from [Shielded Sol](https://www.shieldedsol.com), 10-minute cache, so it never sees a visitor's IP), `/crowd?rail=`, `/sponsor` (GET `{ feePayer }`, `null` when no sponsor runs here; POST `{ transaction }` base64 → `{ signature }`), `/predictions/*` ([Predictions](#predictions)).

## Monitor

`tsx src/main.ts monitor` runs only the monitor: no server, sponsor or liquidator. Needs `RPC_URL`. Alerts and setup: [deploy/README.md](../../deploy/README.md#alerts-and-logs).

## Liquidator

- Its key needs SOL for fees and its own user account (`pnpm user open` in `scripts/`), which receives the caller half of liquidation fees.
- Follows user accounts with `getProgramAccounts` plus `programSubscribe`, reconnecting if the stream drops and reading every account again every 2 minutes.
- Each tick simulates `liquidate` for every open position, largest first, and sends only what the program accepts; sends `reconcile` only when insurance, pause or an insurance position would change.
- Once the pool has a rent receiver, it also closes accounts that never deposited and whose rent the sponsor paid, 7 days after they opened (`close-abandoned`, `close-abandoned-failed`, `close-abandoned-skipped`), and never its own. If the alias's USDC account no longer belongs to it, it closes the pool account without it. Its own account must be opened with `pnpm user open` paying its own rent, so it is never abandoned.
- A tick with a failing or skipped liquidation or reconcile counts as failed, so `/health` goes red if it lasts. `reconcile-failed` needs a human: every pool instruction is failing.

## Sponsor

Checks the alias's partially signed v1 transaction, then forwards it to Kora `signAndSendTransaction`. Refused unless:

| Check | Rule |
|---|---|
| Instructions | Pool `open_user`, `deposit`, `withdraw`, `place_market_order`, `close_account` |
| `open_user` | With a deposit from the same alias (its setup fee pays the rent back), or with the USDC account below |
| USDC account | With `open_user` only: the sdk's `createAta` for the alias's own USDC account plus `lockCloseAuthority` to the pool PDA, so the rent can't be taken back. Rails whose relayer doesn't create it (Cloak) need it |
| Sponsor | Fee payer; rent payer only in `open_user` and that USDC account create; rent receiver only as `close_account`'s destination |
| SOL for exits | The sdk's `buyGas` and nothing else in the transaction, byte for byte: the alias pays 0.50 USDC to the sponsor's USDC account and gets 0.0056 SOL. Create that account once before going live: Kora refuses to create a token account its fee payer owns, so until it exists every exit that needs SOL fails. Raise `GAS_PRICE` before SOL nears $85, or each sale loses money |
| Signers | Exactly one alias, whose signature must verify |
| Policy | The sdk's transaction policy |

| Limit | Value |
|---|---|
| Requests per IP (IPv6 per /64) | 30 a minute |
| Requests per alias | 10 a minute |
| `open_user` per IP | 3 an hour |
| `open_user` without a deposit | 6 an hour in total |

- No lamport budget. Flat deposit, withdraw and order fees pay the sponsor back for those transactions, and the setup fee charges each account its rent on its first deposit. This only pays the rent back while `charge_rent` is on. Only the Cloak set-up opens an account without a deposit: if it never deposits, the liquidator closes it 7 days after it opened (`close-abandoned`) and returns the rent to the pool's rent receiver, which should be the sponsor. The USDC account's rent comes back only if that account is still empty and still the alias's, so a set-up that is never used can cost up to 0.002 SOL; at the cap of 6 an hour that is at most about 0.3 SOL a day, and up to about 5.6 SOL can be waiting for the 7-day close at once. Anyone can use up the cap from two addresses; Cloak set-ups then wait for the next hour and nothing else stops. Watch for `sponsor-balance-low` and top the sponsor up; while it is empty, sponsored withdrawals stop too.
- Empty transactions are refused.
- Limits are reserved before Kora is called and given back only when Kora refuses, so a burst can't overspend them.
- Retries until Kora is up; refuses to sponsor if Kora answers without the API key.
- Cost: about 0.0036 SOL rent per `open_user`, 0.002 SOL more with the USDC account, 0.00006 SOL per other transaction.

## Kora

```bash
cargo +1.97.1 install kora-cli --version 3.0.0 --locked
RUST_LOG=warn KORA_API_KEY=... KORA_SPONSOR_PRIVATE_KEY='[..secret bytes..]' \
  kora --config kora/kora.toml --rpc-url $RPC_URL rpc start --signers-config kora/signers.toml --port 8080
```

- Kora binds 0.0.0.0 and, with `allow_transfer` on for `open_user` rent, signs System transfers up to `max_allowed_lamports` (0.008 SOL, above an exit's SOL) on its own: keep its port on a private network only this server reaches.
- `RUST_LOG=warn` because Kora logs every request at info. Turn off proxy access logs for `/sponsor` and `/predictions/*` too: IP plus time matches the on-chain transaction, and predictions quotes carry the alias in the query string.
- `force_sig_verify` stays off: Kora would verify before adding its own signature and refuse everything.

## Predictions

World prediction markets for a separate private account (core `deriveAliases(...).predictions`). The World key stays here; the browser never sees it. A second Kora (`kora/kora-world.toml`, its own sponsor key) pays fees and rent, so the pool sponsor's policy and allowlist stay unchanged.

| Route | Request | Reply |
|---|---|---|
| `GET /predictions/sponsor` | – | `{ feePayer }`, `null` when predictions are off here |
| `GET /predictions/events` | `category` (`crypto` or `sports`), optional `limit`, `cursor`, `seriesTicker` | World's `/api/v1/events` with `status=active&withNestedMarkets=true&sortBy=volume24h`, events of that category only |
| `GET /predictions/candles` | `ticker` (a World market ticker) | `{ points: [[ts, close]] }`: World's hourly candlesticks of the last 7 days, or its 1-minute ones of the last day when that gives under two, close as the Yes probability. 60-second cache per market |
| `GET /predictions/positions` | `alias` | `{ positions }` from World's `/api/v1/positions`: open bets only, resolved ones drop out |
| `GET /predictions/order` | `alias`, `inputMint`, `outputMint`, `amount` (atoms): CASH → outcome to buy, outcome → CASH to sell | World's `/order` reply (`inAmount`, `outAmount`, `minOutAmount`, `platformFee`, `transaction`, `lastValidBlockHeight`, …); 400 naming `/predictions/setup` until the alias is set up; 503 until the sponsor's fee accounts exist |
| `POST /predictions/trade` | `{ transaction }`: that order, partially signed by the alias | `{ signature }` once Kora co-signed and World's Lander took it |
| `GET /predictions/swap` | `alias`, `inputMint` (USDC or CASH), `amount` (atoms, more than 20,000) | `{ transaction, inAmount, outAmount, minOutAmount, fee, lastValidBlockHeight }`: Jupiter's USDC ↔ CASH route through Manifest plus the swap fee, compiled here. `inAmount` is what the alias spends, `outAmount` and `minOutAmount` what it keeps |
| `POST /predictions/swap` | `{ transaction }`: that swap, signed by the alias | `{ signature }` once Kora signed and sent it |
| `POST /predictions/setup` | `{ transaction }`: sdk `predictionsSetup` in `poolTransaction`, signed by the alias. Once per alias, before its first quote, whether or not a rail already created the USDC account | `{ signature }` |

| Check | Rule |
|---|---|
| Markets | A buy needs World's market for that outcome mint active, initialized, under CASH, in an event of category `crypto` or `sports` (World Terms §6(k) rules out death, crime, politics, war and more). A sell needs only a World outcome mint, so a holding is never stuck |
| Order | Sent to World with only `userPublicKey`, the mints, `amount`, `transactionVersion=v1`, `sponsor`, `sponsorExec=false`, `outcomeAccountRentRecipient` = sponsor (rent of emptied outcome accounts comes back) the app's priority fee, and our fee (`platformFeeScale`, paid in CASH to the sponsor's CASH account). Nothing else the browser sends is forwarded (no destination, payout receiver or fee account) |
| Fee | World charges `platformFeeScale`/1000 × p × (1 − p) CASH a share: scale 20, so 2% × (1 − p) of what is traded. An order whose fee is under $0.01 is quoted once more at the scale that reaches $0.01 (at most 100); one still under it is refused, unless it sells the alias's whole holding of that outcome (read at `confirmed`), so a holding can always be sold, at the normal scale. $0.01 covers a trade's 65,000 lamports up to about $150 a SOL. Swaps pay a flat $0.01 USDC from the alias's USDC account to the sponsor's after the route: taken out of the amount into CASH, out of the USDC received from CASH |
| USDC and CASH accounts | Quotes and swaps need the alias's USDC and CASH accounts to exist with their close authority locked to themselves (read on `RPC_URL`), so nothing sponsored can create them again for the alias to close and keep the rent |
| Trade | sdk `worldOrderRefusal` on World's reply: one DFlow swap between the asked mints, owned by the alias, paid by the sponsor, landed by Lander, its fee in CASH to the sponsor's CASH account, no Predict program instruction, and no emptied account closing to anyone but the sponsor; then the server co-signs only that exact message, once, within 90 s, and only with a valid alias signature (checked before any limit is spent). Kora must return it unchanged before it goes to Lander |
| Swap | World routes USDC through many programs, some of which Kora can't follow, so users swap to CASH first and trade in CASH. Jupiter `/swap/v2/build` with `dexes=Whirlpool,Manifest`, the alias as taker and the sponsor as payer, 50 bps slippage, without Jupiter's account set-up; sdk `cashSwapRefusal` allows one route between the alias's own two accounts followed by the exact swap fee, and caps the loss at 1%. Co-signed like a trade: as built here, once, within 90 s, alias signature first |
| Setup | Byte-equal to sdk `predictionsSetup` for the signing alias, refused once both are locked: the sponsor creates the alias's USDC and CASH accounts if missing and the alias locks each one's close authority to the account itself |
| Kora | `kora-world.toml`: v1 only, at most 3 signatures, 0.0035 SOL a transaction (a set-up's two accounts are 0.003; Kora also counts SOL the sponsor pays inside other programs), the sponsor may fund account creation and transfer SOL (World tops up each new outcome account with 25,400 lamports from it; the server's checks keep any other transfer out), and only DFlow, World (`prediCt…`), its makers (JanusFi, BisonFi, `Tri3NG…`), Jupiter, Manifest, System, Token, Token-2022, ATA, top level and CPI. CASH's transfer hook authority is mutable, so `transfer_hook_policy = "allow_all"` with USDC and CASH as the only allowed tokens |

| Limit | Value |
|---|---|
| Requests per IP (IPv6 per /64), every predictions route but `/predictions/sponsor` | 30 a minute |
| Co-signs per alias | 10 a minute |
| Buys | 20 an hour per IP (an IPv6 /64, like every limit here) and 100 an hour in total. A first buy in a market costs the sponsor about 0.0016 SOL of rent for the outcome account, which World returns to the sponsor when a sale empties it, but pays to the owner when it redeems a won bet itself: those bets cost the sponsor more than the $0.01 fee. Sells paying at least $0.01 are never capped; smaller sales of a whole holding count as buys. A transaction that fails on-chain pays no fee but still costs the sponsor its network fee: only the per-alias and per-IP limits bound that |
| Swaps | 30 an hour per IP; into CASH also 200 an hour in total |
| Set-ups | 3 an hour per IP and 20 an hour in total |
| Slippage | Orders ask World for at most 5% (`slippageBps`, which covers both legs) and any order whose minimum received is more than 5% under its quote is refused |

- Compute limit: orders ask World to size it by simulation (`dynamicComputeUnitLimit`; its default 200k ran out on some buys), and the check takes anything up to the app's 1.4M; the priority fee and loaded-data limit must match the app's exactly. v1 charges the priority fee as a flat lamport amount, so World's limit doesn't change what the sponsor pays.
- Trades and swaps pay the sponsor back in CASH and USDC; set-ups don't. Swap the fees to SOL now and then, and watch `sponsor-balance-low` with `"sponsor":"predictions"`.
- Before going live, create the predictions sponsor's USDC account and its CASH (Token-2022) account. Until both exist, quotes answer 503 and log `predictions-fee-accounts-missing`.
- World's input amount sits inside its route actions, which aren't decoded; the browser shows `inAmount` and signs only its own order.
- With a new `WORLD_API_KEY`, run `pnpm check:world` in this folder, or `docker compose exec api secrets-env ./node_modules/.bin/tsx src/check-world.ts` on the server: it lists markets, asks World for a real buy and sell order and Jupiter for a swap each way, and runs the server's checks on each. It signs and sends nothing, and doesn't ask Kora: `predictions-refused` logs which program Kora refused. A refused key or rate limit also logs `upstream-refused`.
- 135 CASH trades on World (7 December 2026) used only programs `kora-world.toml` allows. Live orders with our fee pass `worldOrderRefusal`, and swaps with the fee pass `cashSwapRefusal` (`pnpm check:world`, 8 December 2026). Set-up and a swap each way were simulated on mainnet.
- Not yet exercised on mainnet: Kora signing a transaction Lander still has to sign.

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

With `COUNTRY_HEADER`, every route but `/health`, CORS preflights and the read-only market data (`GET /candles`, `/predictions/events`, `/predictions/candles`, so the site can be looked at from anywhere) answers 451 for US, CA, GB, CU, IR, KP, SY, RU, BY ([Phoenix's terms](https://www.phoenix.trade/terms-of-service)), `XX` (unknown), `T1` (Tor), or a missing header. `/predictions/*` also answers 451 for every country on [World's list](https://docs.world.xyz/countries): AU, BE, BI, CF, CD, ET, FR, DE, IQ, IT, JP, LB, LY, MM, NL, NI, PL, SG, SO, SS, SD, TW, TH, UM, VE, YE, ZW; and for the US territories Cloudflare reports apart from the US (PR, GU, VI, AS, MP). IN is open for testing: World's list doesn't name it, but its own jurisdiction check refused it, so get World's answer before a public launch.

- Crimea, Donetsk, Luhansk and the occupied parts of Kherson and Zaporizhzhia can report as UA and get through: only the web app's attestation covers them.
- Won't start with a Kora var or `WORLD_API_KEY` but no `COUNTRY_HEADER` (unless `GEOFENCE=off`), or with `COUNTRY_HEADER` but no `TRUST_PROXY=1`.
- The header is only trustworthy if the server accepts traffic from the proxy alone (Cloudflare IP ranges or authenticated origin pulls).
- Withdrawals get the 451 too; funds wait in the pool, which never pauses withdrawals. The docs say so.
