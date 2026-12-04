# @nameless/rails

One adapter per privacy rail behind `RailAdapter`. Hackathon: Privacy Cash only. Notes per rail: `.research/privacy-rails.md`.

| Export | Does |
|---|---|
| `privacyCash` | `hides.link = true`. `open` derives the note key from a SIWS-shaped message naming `origin`, the owner and `plan`, so every funding plan starts with an empty note key and no other site's "Privacy Money account sign in" signature unlocks it. Notes and withdrawals use `connections.recipient`. Deposits use `connections.owner` with nullifier lookups cut off: if the plan's key already has notes, `deposit` refuses before the owner signs. `terms` gives the planner the rail's exact fee function. `deposit` expands `keepOut` with `walletLinks`, resolves the tx's lookup tables, refuses a table owned by a kept-out account, runs the core guard before the owner signs, refuses if the wallet returns a different message than it was shown, and sends no referrer. `withdrawTo(to, amount)` computes the gross from the rail's current fee, refuses the owner's own wallet and USDC account, refuses when the two largest notes can't cover it (the SDK would silently send less), and flags a partial or off-amount result. The SDK logger is silenced at import |
| `RailError` | `outcome`: `refused` (screening, nothing moved), `failed` (nothing moved, including every check and lookup before sending), `unknown` (may have moved: settle, never retry blindly). A refused deposit is `unknown`: the relayer holds a signed tx that can land until its blockhash expires. Messages can name the alias: never send them to a server |
| `openJournal` | IndexedDB record of planned rail ops for resume after reload. `run` claims an op (`submitting`, committed, with the rail balance before and its expected change: `+amount` deposit, `-gross` withdrawal) before sending; on reload a claimed op becomes `unknown` and is never sent again. `settle` turns an `unknown` op `done` when the balance moved by exactly its change, `failed` when it is unchanged 5 minutes after the claim, and leaves it `unknown` otherwise; settle before running the next op. `done` ops record `doneAt` (epoch ms) to rebuild the schedule. The journal name must not contain an address |

What each side sees:

| Who | Sees |
|---|---|
| Owner's RPC | The owner's balances, the rail's tree, config and lookup table, the deposit tx and its status. Never a nullifier, note or withdrawal |
| Recipient's RPC | Nullifier lookups for the plan's notes, the withdrawals and their status |
| Privacy Cash relayer | The deposit (sender = owner) and every withdrawal (recipient = alias), from the same browser |
| Local storage | The journal keeps exact deposit and chunk amounts unencrypted in IndexedDB. Amounts are public on-chain, so anyone with access to the browser can match the owner to the alias by amount. `clear` once a plan's rail balance is 0 |

Keep each plan id until its rail balance is 0: it is the only way back to the plan's notes. Plan notes don't show on privacycash.org, which only knows the generic sign-in key. A wallet with non-deterministic signatures derives a different key on every `open`, so it can't reopen a plan.

Not yet: the exit path (alias deposits back). The SDK makes the depositor pay its own fee and requires 0.002 SOL on it, so it can't run with Kora as fee payer (C8).

Browser builds need `Buffer`, `process` and Node `crypto` shims: the SDK reads `process.env` at import and encrypts notes with Node `crypto`.
