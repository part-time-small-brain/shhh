# @nameless/rails

One adapter per privacy rail behind `RailAdapter`. Hackathon: Privacy Cash only. Notes per rail: `.research/privacy-rails.md`.

| Export | Does |
|---|---|
| `privacyCash` | `hides.link = true`. Deposits use `connections.owner`; notes and withdrawals use `connections.recipient`, so the owner's RPC never sees the tx that pays the alias. `open` signs the rail sign-in message as the owner and keeps the SDK's note cache in memory only. `terms` gives the planner the rail's exact fee function. `deposit` resolves the tx's lookup tables and runs the core guard against `keepOut` before the owner signs; no referrer. `withdrawTo` refuses the owner's own wallet and USDC account, refuses a chunk planned under fees the rail no longer charges, refuses when the two largest notes can't cover the request (the SDK would silently send less), and flags a partial or off-amount result |
| `RailError` | `outcome`: `refused` (screening, nothing moved), `failed` (nothing moved, including every check before sending), `unknown` (may have moved: reconcile, never retry blindly). Messages can name the alias: never send them to a server |
| `openJournal` | IndexedDB record of planned rail ops for resume after reload. An op is claimed (`submitting`, committed) before it is sent; on reload a claimed op becomes `unknown` and is never sent again. Stores amounts and state only, no addresses or tx signatures; `clear` once a plan is finished |

Not yet: the exit path (alias deposits back). The SDK makes the depositor pay its own fee and requires 0.002 SOL on it, so it can't run with Kora as fee payer (C8).

Browser builds need `Buffer`, `process` and Node `crypto` shims: the SDK reads `process.env` at import and encrypts notes with Node `crypto`.
