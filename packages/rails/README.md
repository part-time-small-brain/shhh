# @nameless/rails

One adapter per privacy rail behind `RailAdapter` (`id`, `name`, `hides`, `open`): `privacyCash`, `cloak`, `nimbus({ gatewayToken, assetsBaseUrl })`, `magicBlock`. All have `hides.link = true`. Notes per rail: `.research/privacy-rails.md`.

## Every adapter

| Step | Rule |
|---|---|
| `open` | Before any signature, refuses owner and recipient RPCs on one provider (core `sameProvider`), an empty `keepOut`, and a token the rail doesn't move |
| Owner key (pool rails) | Core `signDeterministic` over the note-key message naming `origin`, the owner and `plan`, never the SDK's fixed sign-in message, so no other site's signature unlocks a plan. The origin is text a phishing page can copy; only wallets that check the SIWS domain protect it |
| Deposit | Sent on `connections.owner`. The owner signs only a tx built on a blockhash the adapter fetched there, loading only the rail's lookup tables (`RAIL_META`), checked by the core guard against `keepOut` plus `walletLinks`, refused if the wallet changed it while signing, and handed to `onSigned` before it is sent. No referrer, affiliate code or memo |
| `withdrawTo(to, amount)` (pool rails) | Refuses the owner's wallet and USDC account, then grosses `amount` up with core `grossFor`. Notes, balance and withdrawals use `connections.recipient` |
| Queue (pool rails) | Note scans, deposits and withdrawals run one at a time per session |

## Per rail

| | Privacy Cash | Cloak | Nimbus | MagicBlock |
|---|---|---|---|---|
| Kind | Pool | Pool | Pool | Route: one transfer, payouts scheduled by MagicBlock, no balance |
| Token | USDC, SOL (the alias's exit gas) | USDC | USDC | USDC |
| SDK (pinned) | `privacycash` 1.3.3 | `@cloak.dev/sdk` 0.2.23 | `@umbra-privacy/nimbus-solana-web` 0.6.0 | none: `payments.magicblock.app` API |
| Key | SHA-256 of the plan signature | SHA-256 of the plan signature, then the SDK's spend key, UTXO keypair and `nk` | SHA-512 of the signature for plan `nimbus`: one account per owner and origin | none |
| Owner also signs | Nothing | Viewing-key registration at each `open`; each withdrawal's relay request (valid 300 s, so a wallet owner must be at the tab for each chunk) | Registration on the first deposit | Nothing |
| Fee | `/config`, which the SDK reads once per page load | Pool `PoolConfig` at call time (0.45 USDC + 0.3% on 2026-12-05) | Pool fee policy at call time (10 bps withdrawal, 0 deposit on 2026-12-05) | 0.1% |
| Min chunk | Rail config | 1 USDC | Relayer minimum (0) | 5 USDC parts |
| Creates the recipient's USDC account | Yes | No: the recipient needs one | Yes, free while the relayer sponsors | Yes |

Per-rail checks and quirks:

- **Privacy Cash.** Withdrawals spend at most the two largest notes (the SDK would silently send less) and, when the rail reports indexing pending, wait up to 60 s for `balance()` to show them, else `unknown`. Nullifier lookups on the recipient RPC get 3 attempts of 10 s, then `failed` (the SDK alone retries forever). Deposits use their own note cache with lookups cut off, and refuse a plan key that already has notes. A fee change after page load fails withdrawals until reload. A partial or off-amount withdrawal is `unknown`. Don't call `balance()` before the first scheduled withdrawal, so the recipient RPC never scans right after the deposit. The SDK logger is silenced
- **Cloak.** Registering `nk` lets Cloak read every note of the plan: it learns owner → recipient. Notes come from the relay's note index (about 1.4 MB per scan, no nullifier sent). A deposit refuses existing notes or unverified index candidates, and the owner signs at most one tx, which must call the Cloak program. Withdrawals spend at most the two largest notes through `partialWithdraw` with `maxRootRetries: 1` (each retry asks the owner to sign again), then wait up to 60 s for the index to show them, else `unknown`. A screening refusal is `refused` (`failed` if retryable); after the owner signed, errors are `unknown`, except a settlement that failed on chain and the SDK's refusal of a first approval that took too long. The SDK's optional peer `@solana/web3.js >=1.99.0` is unmet: only `signerFromWalletAdapter` needs it, and we never call it
- **Nimbus.** Refuses a build without a gateway token. The registry binds a wallet to one platform wallet for good: a wallet the Umbra app registered is `refused`, and once nameless registers one the Umbra app can't use it. Refuses an owner without `signWireTransaction`. The owner signs only version 1 txs it pays for, with no priority fee, signed by exactly the owner and its platform wallet: a registration calls the user registry (`user69Y…`) and the pool's `register` once; a deposit (at most one tx) calls the pool's `process` once, with at most one `CreateIdempotent` of the platform wallet's USDC account and one `TransferChecked` of at most the deposit into it. A non-zero deposit fee is refused. Withdrawals sign nothing and deduct fees (`fees: 'deducted'`); a payout other than `amount` is `unknown`. A screener denial is `refused`. A first exit needs about 0.003 SOL. Assets are self-served and checked against the SDK's digests; proving runs on workers
- **MagicBlock.** `planMagicBlock(deposit, level)` plans one arrival of `split` equal 5 USDC multiples (`MAGICBLOCK_LEVELS`: Fast 2 parts in 2–10 min, Balanced 3 in 30 min–3 h, Max 5 in 6–48 h); the deposit is the arrival plus fee, so the score is 0 bits at every level. `deposit` needs `route`, refuses the owner as destination, any other arrival or amount, and a built tx unless the owner is sole signer and fee payer, every instruction calls `SPLxh1…`, and one private transfer sends exactly the arrival. The guard also keeps out the destination and its USDC account. An API 403 or 451 is `refused`. Never sends `memo`, `clientRefId`, `gasless`, `platformFee*` or `fromBalance: ephemeral`. `arrived(to, deposit)` sums payouts from the vault `EgUQeWL…` to `to`'s USDC account after the deposit's slot. `balance()` is 0 and `withdrawTo` refuses

## Exports

| Export | Does |
|---|---|
| `RailError` | `outcome`: `refused` (screening or a rail that won't take this wallet; nothing moved), `failed` (nothing moved, including every check before sending), `unknown` (may have moved: settle, never retry blindly; `tx` when known). A refused deposit is `unknown`: the relayer holds a signed tx that can land until its blockhash expires. Messages can name the alias: never send them to a server |
| `Route`, `RailSession.arrived` | A route rail's deposit takes the destination and arrival; the app settles its ops by `arrived` instead of `balance()`. Pool rails ignore `route` |
| `openJournal` | IndexedDB record of planned rail ops for resume after reload, holding a Web Lock until `close`. A deposit op carries its plan id, rail and a salted owner hash (never the address): add it before `open`/`deposit`. `run` refuses while any op is `submitting` or `unknown`, claims a `planned` or `failed` op before sending, and records the signed tx through `onSigned`. A claimed op is `unknown` after reload and never resent. `settle` checks a deposit's tx on the owner RPC, a withdrawal's tx or exact balance change on the recipient's (`failed` if unchanged or unsigned after 5 minutes). `remove(ids)` deletes one plan's ops. The journal name must not contain an address |
| `@nameless/rails/meta` | `RAIL_META[id]`: name, program ids and lookup tables. Imports no rail SDK, so the app's main chunk can use it |

## What each side sees

| Who | Sees |
|---|---|
| Owner's RPC (use a different provider and key from the recipient's) | The owner's balances, the rail's tree, config and lookup table, the deposit tx and its status. Never a nullifier, note or withdrawal |
| Recipient's RPC | Nullifier lookups for the plan's notes, the withdrawals and their status. For MagicBlock, the destination's USDC history from the end of the plan's window |
| Privacy Cash relayer | The deposit (sender = owner) and every withdrawal (recipient = alias), from the same browser |
| MagicBlock (`payments.magicblock.app`, its TEE operator, its validators) | The API gets owner, destination and amount in plain JSON from the browser's IP, and builds the transfer with the destination encrypted for its Intel TDX enclave, which decrypts it and schedules the payouts. We can't read the ciphertext, so where the money goes is MagicBlock's word. Private from the public, not from MagicBlock. MagicBlock says it screens with Range and geofences by IP. On-chain, the owner's transfer and the validator's later clean-up name the owner, never the destination; each payout (signed by a MagicBlock validator, from the shared vault `EgUQeWL…`) names the destination, never the owner. Amounts are public on both sides and the parts add up to the deposit minus 0.1% |
| Nimbus (Umbra) | Registration publicly ties the wallet to its platform wallet. Its context service (`context.api-v2.umbraprivacy.com`) gets the account's identity commitment at every session, with each deposit the depositing wallet (as the note's recipient), and with each withdrawal the recipient's USDC account and amount; its three guardian nodes each get a share of every transaction's viewing key (and of the account's outgoing viewing key at registration); the screener (CipherOwl and OFAC) checks the depositing wallet and each recipient; the relayer sees every withdrawal. All from the same browser; the gateway-fronted services (guardians, screener, fee enclave, data endorser, relayer) also get our app's gateway token, the same for every user. Private from the public, not from Nimbus. Note sync downloads every note from the indexer (`data.api-v2…`, its CDN), so the indexer learns nothing about which are yours |
| Cloak relay (`api.cloak.ag`) | The plan's viewing key registered to the owner, the deposit quote (owner, amount), every withdrawal's screening quote request (`/range-quote` with `wallet` = owner, `recipient` and both nullifiers; its screening provider, likely Range, gets wallet and recipient), every withdrawal request signed by the owner naming the recipient, and note-index downloads, all from the same browser. Private from the public, not from Cloak. Each withdrawal tx carries the relay's Ed25519 screening quote, whose 32-byte field we could not decode (not any account of the tx) |
| `storage.googleapis.com` | The Cloak proving files (`transaction.wasm`, `transaction_final.zkey`), fetched on the first proof and checked by the SDK against pinned SHA-256 digests. `transaction.wasm` is executable code (the witness generator); we accept it only because of that pinned digest. It sees the IP and the time |
| `assets.api-v2.umbraprivacy.com` | Nimbus's proving keys and witness files (up to about 150 MB, fetched per circuit on the first proof and cached in IndexedDB), checked against digests pinned in the SDK. It sees the IP and the time |
| Local storage | The journal keeps the plan id and exact deposit and chunk amounts unencrypted in IndexedDB. Amounts are public on-chain, so anyone with access to the browser can match the owner to the alias by amount. `remove` a plan's ops once its rail balance is 0. Nimbus keeps its account's notes and history in its own IndexedDB note store, per origin |
| Browser console | The SDK calls `console.*` directly, bypassing `setLogger`. Every withdrawal prints its change note (amount, tree index, commitment). Failures print the RPC error from the deposit limit read and the lookup table fetch (may include the RPC URL), and the note commitments of a failed Merkle proof fetch |

The plan id is not derivable: persist it (the journal's deposit op) before the deposit and keep it until its rail balance is 0, or that plan's funds are stranded. Plan notes don't show on privacycash.org or cloak.ag. Nimbus has no per-plan key: its balance is shared across the owner's Nimbus plans.

Browser builds need `Buffer`, `process` and Node `crypto` shims (Privacy Cash). The Cloak SDK refuses a relay other than `api.cloak.ag`, a localhost RPC and proving files from anywhere but its pinned base. The Nimbus SDK needs IndexedDB, Web Locks, module workers and WebAssembly; Umbra tests it on desktop Chrome only.
