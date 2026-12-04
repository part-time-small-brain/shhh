# @nameless/rails

One adapter per privacy rail behind `RailAdapter`. Hackathon: Privacy Cash only. Notes per rail: `.research/privacy-rails.md`.

| Export | Does |
|---|---|
| `privacyCash` | `hides.link = true`. `open` signs the rail sign-in message as the owner and keeps the SDK's note cache in memory only. `terms` gives the planner the rail's exact fee function. `deposit` resolves the tx's lookup tables and runs the core guard against `keepOut` before the owner signs; no referrer. `withdrawTo` refuses the owner's own wallet and USDC account, refuses when the two largest notes can't cover the request (the SDK would silently send less), and flags a partial or off-amount result |
| `RailError` | `outcome`: `refused` (screening, nothing moved), `failed` (nothing moved), `unknown` (may have moved: reconcile, never retry blindly) |
| `openJournal` | IndexedDB record of planned rail ops for resume after reload. An op is claimed (`submitting`, committed) before it is sent; on reload a claimed op becomes `unknown` and is never sent again. Stores amounts and state only, no addresses or tx signatures; `clear` once a plan is finished |

Not yet: the exit path (alias deposits back). The SDK makes the depositor pay its own fee and requires 0.002 SOL on it, so it can't run with Kora as fee payer (C8).
