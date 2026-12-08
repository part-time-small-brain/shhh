# @shhh/web

The landing page and the trading app: connect, derive the private account (alias), fund it through a privacy rail, trade SOL and BTC perps from the pool, exit to a fresh wallet. The Predictions screen trades World markets from a second private account through `apps/server`'s predictions routes. Loads zero third-party scripts. Rail behaviour, refusals and who sees what: [`packages/rails/README.md`](../../packages/rails/README.md).

## Routes

| Path | Shows |
|---|---|
| `/` and any unknown path, except the app's paths on `VITE_APP_URL` | The landing page (`src/landing/`, all copy in `copy.ts`). It loads no app, rail, wallet or Solana code and names no partner (`src/landing/bundle.test.ts`). `Scene.tsx` draws the portrait (`public/portrait.json`) and the payment lanes on a canvas, driven by scroll |
| `/app`, `/app/trade`, `/app/predict`, `/app/portfolio` | Without `VITE_APP_URL`: the app, loaded on demand, on that screen. The host must serve `index.html` for them |
| `/`, `/trade`, `/predict`, `/portfolio` on `VITE_APP_URL` | The app on that screen (`/` is Trade), on that origin only. On every other origin they are the landing and its app links point there; Pages redirects `/app` and `/app/*` there (`public/_redirects`). Screens stay mounted when the path changes |
| `/docs` | Redirected to `docs.shhh.markets` on Pages; the landing links there |

## Run

`pnpm dev` with these set (or in `apps/web/.env.local`):

| Env | Required | Effect |
|---|---|---|
| `VITE_ALIAS_RPC_URL` | yes | The alias's RPC. Ships in the bundle: restrict its key to this app's origin |
| `VITE_OWNER_RPC_URL` | yes | The main wallet's RPC. Another provider than the alias's is recommended: on the same one (core `sameProvider`) every funding plan gives that reason instead of a crowd size |
| `VITE_SERVER_URL` | no (`http://localhost:8787`) | `apps/server`: `/sponsor`, `/phoenix`, `/candles`, `/tvl`, `/crowd`, `/predictions/*`. Set the server's `WEB_ORIGIN` to this app's origin |
| `VITE_APP_URL` | for `vite build` | The app's origin, e.g. `https://app.shhh.markets` (`http://localhost:4173` for `vite preview`), no path or trailing slash; `vite build` fails on a missing or bad value. There the app is at `/`; on any other origin `/` is the landing. `public/_redirects` and the docs' Open app link hardcode `app.shhh.markets`: keep them in step |
| `VITE_EXIT_RPC_URL` | no | Turns on the rail exit. A third provider is recommended: sharing one with either RPC above (core `sameProvider`) gives every exit plan that reason instead of a crowd size |
| `VITE_NIMBUS_GATEWAY_TOKEN` | no | Umbra's token for this app (dev@umbraprivacy.com), public in the bundle. Adds Nimbus; unset, a saved Nimbus plan can't continue |

Light and dark modes follow the system until the user picks one (`theme.ts`, kept in `localStorage` per origin). Fonts ship with the build.

The alias is derived per origin: localhost and production give different accounts.

## Open

Trade and Predict work before any wallet connects, reading only public data. Open app on the landing zooms through the portrait's lips (`landing/Welcome.tsx`), then goes to the app, which starts from the same lanes; the theme goes along in the URL hash. Connect wallet, or Portfolio without one, zooms back out for the steps below; opening `/portfolio` directly without one shows a Connect wallet card.

## Connect

1. The user attests they are not in, or a resident or citizen of, a blocked country or region (including Crimea, Donetsk, Luhansk and the occupied parts of Kherson and Zaporizhzhia, which the server's geofence can't tell from UA) and not hiding their location. Declining stops connecting until a reload; looking around still works.
2. The browser checks the main wallet, its shared accounts and its earliest funder (fee payer of its oldest transaction, owner RPC; a wallet with 10,000 or more transactions is refused, since its funder can't be found) against OFAC's list pinned in the bundle (`sanctionsRefusal` in core; refresh it before every deploy). A listed address, or a failed funder lookup, stops connecting.
3. The wallet signs the alias message (`deriveAliases` in core): twice the first time it signs in a browser, to check both signatures match, then once. `knownSignatures.ts` keeps a one-way fingerprint of each checked signature in `localStorage`, past Disconnect; it names no address and no key can be made from it. That signature makes the trading and predictions aliases. Their keys live only in the tab: `session.ts` keeps them as non-extractable CryptoKeys in IndexedDB under an id in `sessionStorage`, so a refresh silently reconnects the same wallet account and rebuilds both aliases without a signature. Another wallet account, an OFAC hit, no wallet answer within 3 s, Disconnect (account menu) or the app opening in a tab without that `sessionStorage` id wipes them; until then they stay on disk. Duplicating the tab copies the id. The steps are in `Connect.tsx`.

## Who signs what

| Signer | Signs |
|---|---|
| Main wallet | The alias message; its plans' note-key messages and deposits. Cloak: the viewing-key challenge for its own key on a plan's first deposit or withdrawal in a session, and every withdrawal request (nothing else while withdrawing). Nimbus: its one-time registration (version 1: refused for wallets that can't sign it). Never a trade |
| Alias | Pool transactions (`poolTransaction`, sponsor-paid). Rail exits: its note-key message, Cloak's two requests, Nimbus transactions it pays for with no lookup table (`aliasRailOwner`), MagicBlock's transfer. The core guard keeps the main wallet and its USDC and CASH accounts out, resolving only the rails' lookup tables and tables Cloak's relay owns (`lookupTables`, alias RPC), and never resolving a table that is itself a linked address |

## Flows

| Flow | Depositor → recipient | RPCs | Journal | Refused when |
|---|---|---|---|---|
| Funding | Main wallet → rail → alias | owner, alias | `shhh-funding` | Cloak picked and the alias has no USDC account (see below); depositor short of USDC or SOL |
| SOL gas | Main wallet deposits a random 0.03, 0.04 or 0.05 SOL into Privacy Cash → 0.01 SOL to the alias, right away or after 30–90 min | owner, alias | `shhh-exit-gas` | Privacy Cash's minimum or fee would strand the deposit; wallet short of SOL |
| Rail exit | Alias → rail → checked fresh wallet | alias, exit | `shhh-exit` | Destination fails the exit checks; alias short of USDC or SOL |
| Direct exit | Pool withdraw straight to the fresh wallet's USDC account, sponsor-paid | alias | none | Destination fails the exit checks or has no usable USDC account |

SOL a depositing wallet must hold besides the deposit (`depositShortfall`):

| Rail | SOL | Why |
|---|---|---|
| Privacy Cash | 0.002 | the rail SDK's floor for a depositor |
| Cloak | 0.004 | rent for Cloak's nullifier and quote accounts |
| Nimbus | 0.003 | first deposit registers and pays rent for the platform wallet's USDC account |
| MagicBlock | 0.0055 | its 0.00453928 SOL setup charge per transfer, the fee and the wallet's rent-exempt minimum |

The rail exit buys SOL (`buyGas`, 0.0056 SOL for 0.50 USDC) under 0.005 SOL (0.0055 with MagicBlock) before its deposit, so expect one before each MagicBlock exit. SOL plans an earlier version started stay listed and finish.

## Plans

Funding, SOL gas and rail exit plans all run through `src/usePlans.ts` (withdrawals in `src/withdrawals.ts`).

- **Speeds.** Quickly (`fast`): one chunk 1–3 min after the deposit lands. Quietly (`max`): 5 over a few hours. Chunks run from the open tab; closing it pauses the plan until Continue. Cloak funding offers Quickly only (the wallet signs each withdrawal request, valid 300 s); every other rail and every exit offers both. Deposits and exits show the balance with a Max button. An exit's last payment takes everything left, resized when sent if the fee rose (`paysOutAll`).
- **Quote.** `quote.ts` reads the rail's fees and crowd without a signature, so each chunk, its fee, arrival and score show before the wallet signs anything. No score, no deposit button. Starting a plan reads the fees again over the depositor's RPC, so this check adds no request on the recipient's RPC just before the deposit, and stops before any signature if one rose (`assertStillQuoted`). Quotes load only while Deposit is on screen and expire after 10 minutes.
- **Accounts.** The predictions alias has its own journals (`shhh-funding-predictions`, `shhh-exit-gas-predictions`, `shhh-exit-predictions`). Funding and gas plans record the alias they pay (`planHash`) and refuse any other. Its balances and Withdraw load only once it is picked in Portfolio, since reading its balance shows the alias RPC both aliases.
- **Screens.** Trade, Predict and Portfolio stay mounted and only hide, and so do both accounts' Deposit and every Withdraw opened: unmounting one stops its withdrawals.
- **Journal.** IndexedDB, one tab at a time. Ops are keyed `<plan>:deposit`, `<plan>:withdraw-<i>`; the deposit op records the rail and a salted hash of the depositor, never its address. A resumed plan reopens its recorded rail; one from another wallet refuses to run.
- **Timing.** Each withdrawal waits its own gap after the previous one landed (`nextStep`), so overdue chunks never go back to back. The fee is read when each chunk is sent; a rail balance below its gross means wait and retry.
- **Stuck deposit.** A `planned` or `failed` deposit offers Deposit again (same plan id) and Discard plan (only while no withdrawal was ever claimed).
- **Leftovers.** Once every chunk is done or refused, Withdraw what's left sends a round amount (`planSweep`) 10–60 min after the last one. When the journal's leftover (`stuckLeft`) can't cover the rail's fee and minimum, the plan offers Clear plan instead. Finished plans with nothing left to do sit in a closed Past plans list under the open ones. Ops are removed only when the rail balance is 0 and the journal agrees.
- **Backup.** Each plan shows its id: the browser keeps it and the key comes from the owner's signature over it; both are needed.

Rail-specific behaviour in the app:

| Rail | Behaviour |
|---|---|
| Cloak | Its relay doesn't create the recipient's USDC account and the main wallet must not, so funding first offers Set up for Cloak: one sponsored transaction with `open_user`, the USDC account and its close authority set to the pool PDA (#14). The card says the set-up is public. Other rails never look the account up |
| Nimbus | One account per owner, so a new Nimbus plan folds that owner's finished ones into it. Its note key is signed over plan id `nimbus`, so losing a plan id strands nothing. A wallet registered elsewhere (the Umbra app) is refused |
| MagicBlock | One transfer; MagicBlock pays the planned parts (`planMagicBlock`) with the tab closed. The app sums payouts from MagicBlock's vault to the recipient since the deposit; still short a day after the window, the plan finishes as refused and Clear plan removes it |

## Portfolio

One page per account (Trading or Predictions), the only place money moves:

| Tab | Trading account | Predictions account |
|---|---|---|
| Deposit | Funding plan (wallet → rail → private account), then into the pool by itself, for exactly what landed (`useAutoDeposit`), with the pool's deposit fee per payment and first-deposit rent on the way in (`FundCosts`). Move into the pool covers MagicBlock, which pays on its own time, and what a closed tab or a refusal left behind | Funding plan |
| Withdraw | Rail exit; Send first gathers what the private account is short of from the pool (`poolSource`, `cover`), with nothing moving it back meanwhile. Direct exit from the pool, folded (`DirectExit.tsx`) | Rail exit; gathers from CASH (`cashSource`) |
| Swap | – | USDC ↔ CASH through the server's Jupiter route (`Swap.tsx`) |

Each tab shows its fees where the money moves: the rail's fee per payment and the SOL its depositor pays, the pool's deposit fee, first-deposit rent and withdrawal fee read from the pool account, and Jupiter's quote for a swap. Trade's order panel adds Phoenix's taker fee from the orderbook header (`takerFeeMicro`).

## Exit checks

The direct exit refuses the main wallet; a rail exit may pay it, with a line saying amounts and timing can match it. Both refuse its shared accounts, its earliest funder, both aliases, a wallet checked for the other alias this session and every sponsor the server named this session, asked again on each check (as wallet or USDC account), a destination whose SOL or USDC account any of them paid for (the payer of the oldest transaction of each, read on the exit RPC for rail exits and the alias RPC for the direct exit), OFAC-listed addresses (`exitRefusal`), token accounts, off-curve wallets, and USDC accounts that are frozen, someone else's or missing (`usdcAccountRefusal`). A missing account is allowed for a rail exit through a rail that creates it (not Cloak, nor while a Cloak exit plan is open). Rail-exit lookups and withdrawals run on the exit RPC. The destination is not stored, only a salted hash on the plan: after a reload, check the same wallet again to continue. A check counts only for the rail picked when it started. The direct exit links the alias to the destination on-chain; the card says so, and with a shared wallet and alias provider also warns that the alias RPC reads the destination, so that provider can link all three.

## Trading

Marks come from Phoenix's perp asset map (alias RPC), the account the program reads. Orders fill at most 1% from the mark shown, possibly partly; the program clamps limits to 5% of the on-chain mark. Marks older than 150 slots are labelled stale and block orders and withdrawals with open positions.

## Predictions

The screen works when `/predictions/sponsor` names a fee payer. When it answers 451 the markets still show, with no way to bet. Where trading itself is blocked (`/phoenix` answers 451) the app offers no Connect wallet at all; otherwise it says predictions aren't open. Once connected, the user first attests they are not a resident, citizen or company of World's restricted countries, which geofencing can't see; funding the predictions account waits for that too. Crypto and sports events show as cards, likeliest outcome first; an event opens its chart (`/predictions/candles`), outcomes, rules and a buy panel. World's images are never loaded. `world.ts` checks every World order and Jupiter swap with the sdk's refusals before the alias signs it. The price loads once typing stops and again every 40 s (`useOffer`); a sale asks on click. The first price also sets up the alias's USDC and CASH accounts. A buy swaps the missing USDC into CASH first. Open bets come from World, balances from the alias RPC; funding, withdrawing and turning CASH into USDC are on Portfolio.

## Privacy score

Each chunk counts comparable USDC deposits into the plan's rail (at least its gross, 10 min to 7 days old, from `/crowd?rail=`), minus 4 bits under an hour after the deposit, 2 under a day, 1 for the same token in and out, and zero within a fee of the deposit or when one RPC provider serves both sides (`chunkBits` in core). The Fund picture shows the raw count behind that added-up entry (`similarDeposits`) with no rating. The payouts added up count too, as one more entry, against only the deposits the planner could have turned into them (`depositCeiling`), with no one-fee check. The plan scores its weakest entry.

| Rail | Crowd | Note |
|---|---|---|
| Privacy Cash | its USDC pool | biggest crowd |
| Cloak | tiny | Cloak learns the link |
| Nimbus | small | Nimbus learns the link |
| MagicBlock | tiny | always 0 bits: its one arrival is within a fee of the deposit |

When the plan's two sides share an RPC provider, the preview, review and side panel give that reason instead of the crowd size, and open plans repeat the reason above Deposit again, Continue and Withdraw what's left. MagicBlock funding gives both reasons: the shared provider and its parts adding up to the deposit.

## Third-party hosts

The rail SDKs, Privacy Cash's circuits (19 MB) and Nimbus's files (2.8 MB) load only with the funding and exit cards; the build copies the files under the base path (`circuit2/`, `nimbus/`). A Content Security Policy must allow:

| Host | Directive | For |
|---|---|---|
| `payments.magicblock.app` | `connect-src` | MagicBlock builds the transfer (gets owner, recipient and amount) |
| `api.cloak.ag` | `connect-src` | Cloak's relay |
| `storage.googleapis.com` | `connect-src` | Cloak's proving files, checked against SHA-256 digests pinned in the SDK |
| `assets.api-v2.umbraprivacy.com`, `*.api-v2.umbraprivacy.com` | `connect-src` | Nimbus's proving keys (checked against pinned digests) and services |
| `blob:` | `worker-src` | Cloak's prover |

Nimbus proves on shard workers, so no cross-origin isolation is needed. Cloak's `transaction.wasm` is executable code handed the spend key; we accept it only because the SDK checks its pinned digest.

The rails only run on mainnet: deposits are checks C4, R5, R6 (MagicBlock) and R7 (Nimbus, unrun until the gateway token arrives).
