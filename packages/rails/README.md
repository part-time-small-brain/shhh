# @nameless/rails

One adapter per privacy rail behind `RailAdapter`. Hackathon: Privacy Cash only. Notes per rail: `.research/privacy-rails.md`.

| Export | Does |
|---|---|
| `privacyCash` | `hides.link = true`. `open` refuses one RPC endpoint for both sides and an empty `keepOut`, then derives the note key with core's `signDeterministic` over a SIWS-shaped message naming `origin`, the owner and `plan`, so every funding plan starts on an empty note key and no other site's generic "Privacy Money account sign in" signature unlocks it. Like core's alias message, the origin is text a phishing page can copy; only wallets that check the SIWS domain protect it. Notes and withdrawals use `connections.recipient`; its nullifier lookups get 3 attempts of 10 s, then `failed` (the SDK alone retries forever). Deposits use `connections.owner` with nullifier lookups cut off and their own note cache: if the plan key already has notes, `deposit` refuses before the owner signs. `deposit` expands `keepOut` with `walletLinks`, accepts only the rail's lookup table (`HEN49U2…`), runs the core guard, refuses a message the wallet changed while signing, and passes the signed tx's signature and `lastValidBlockHeight` to `onSigned` before relaying; no referrer. `withdrawTo(to, amount)` computes the gross with the rail fee as of page load (the SDK fetches `/config` once per page): if the rail changes its fee later, withdrawals fail with `failed` until the page reloads. It refuses the owner's wallet and USDC account and refuses when the two largest notes can't cover it (the SDK would silently send less). Both flag a partial or off-amount result, and when the rail reports indexing pending they wait up to 60 s for `balance()` to show the change, else `unknown`. The SDK logger is silenced at import |
| `RailError` | `outcome`: `refused` (screening, nothing moved), `failed` (nothing moved, including every check and lookup before sending), `unknown` (may have moved: settle, never retry blindly). A refused deposit is `unknown`: the relayer holds a signed tx that can land until its blockhash expires. Messages can name the alias: never send them to a server |
| `openJournal` | IndexedDB record of planned rail ops for resume after reload. A deposit op carries its plan id, so add the deposit op before `open`/`deposit`. `run` refuses while any op is `submitting` or `unknown`, runs a `planned` or `failed` op, and claims it first (`submitting`, committed, with the rail balance before and its expected change: `+amount` deposit, `-gross` withdrawal); `send` gets an `onSigned` to hand to `deposit`, which records the signed tx before it is relayed. On reload a claimed op becomes `unknown` and is never sent again. `settle(id, { railBalance, owner })`: a deposit is `done` once its tx is confirmed on the owner's RPC, `failed` if confirmed with an error or not found after its blockhash expired (or never signed after 5 minutes), else `unknown`; a withdrawal is `done` when the balance moved by exactly its change, `failed` when it is unchanged 5 minutes after the claim, else `unknown`. `done` ops record `doneAt` (epoch ms) to rebuild the schedule. Ops cleared mid-send stay cleared. The journal name must not contain an address |

What each side sees:

| Who | Sees |
|---|---|
| Owner's RPC (use a different provider and key from the recipient's) | The owner's balances, the rail's tree, config and lookup table, the deposit tx and its status. Never a nullifier, note or withdrawal |
| Recipient's RPC | Nullifier lookups for the plan's notes, the withdrawals and their status |
| Privacy Cash relayer | The deposit (sender = owner) and every withdrawal (recipient = alias), from the same browser |
| Local storage | The journal keeps the plan id and exact deposit and chunk amounts unencrypted in IndexedDB. Amounts are public on-chain, so anyone with access to the browser can match the owner to the alias by amount. `clear` once a plan's rail balance is 0 |
| Browser console | The SDK calls `console.*` directly, bypassing `setLogger`. Every withdrawal prints its change note (amount, tree index, commitment). Failures print the RPC error from the deposit limit read and the lookup table fetch (may include the RPC URL), and the note commitments of a failed Merkle proof fetch |

The plan id is not derivable: persist it durably (the journal's deposit op) before the deposit and keep it until its rail balance is 0. Losing it strands that plan's funds. Plan notes don't show on privacycash.org, which only knows the generic sign-in key.

Not yet: the exit path (alias deposits back). The SDK makes the depositor pay its own fee and requires 0.002 SOL on it, so it can't run with Kora as fee payer (C8).

Browser builds need `Buffer`, `process` and Node `crypto` shims: the SDK reads `process.env` at import and encrypts notes with Node `crypto`.
