# AGENTS.md

Rules for every human and AI agent working in this repo. Short on purpose. Read it fully before touching code.

## What this is

Private trading on Solana. The user keeps their own wallet, picks the privacy rail they trust (Privacy Cash, Cloak, Umbra), funds a browser-derived alias wallet with no on-chain link to their wallet, and trades Phoenix perps and World prediction markets from it. We deploy no program and never hold funds.

Design, research and open checks live in `.research/` (start with `BRIEF.md`, then `design.md`). It is tracked while the repo is private. Before the repo goes public, remove it from history (`git filter-repo --path .research --invert-paths`) or republish with fresh history; `git rm` alone leaves it in old commits.

## Layout

Created when first needed. Don't add empty packages.

| Path | What | Lang |
|---|---|---|
| `packages/core` | Alias derivation, privacy guard (tx linter), privacy score, fund/exit orchestrator | TypeScript |
| `packages/rails` | One adapter per privacy rail behind `RailAdapter` | TypeScript |
| `packages/venues` | One adapter per venue behind `VenueAdapter` (Phoenix, World) | TypeScript |
| `apps/web` | Trading terminal | TypeScript, React, Vite |
| `apps/sponsor` | Kora config, DFlow key proxy, wallet screening, geofence | TypeScript, Node |

## Commands

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
```

Toolchain: Node 24, pnpm.

## Code rules

- Simplest code that works. If a reviewer needs a minute to follow it, rewrite it.
- No comments. Only exception: one short line where another agent or reviewer would otherwise make a mistake (a unit, a non-obvious invariant, an external quirk). If code needs explaining, rename or restructure it instead. Delete every comment you added before showing a diff.
- Small files with one job. Match the neighbouring file's structure and naming.
- Reuse before adding. No new dependency, abstraction, util or file without a concrete second use.
- No speculative features, flags or config. Build only agreed scope; public docs describe current behaviour.
- Read the code and the docs before changing behaviour. Never assume an SDK method exists: check the package source, its docs or the program IDL.
- Every behaviour change ships with a test that fails before and passes after.
- Tests exist to break things: wrong signer, wrong fee payer, main wallet leaking into an alias tx, amount rounding, rail refusal, replays, resume after reload. Don't write tests that only confirm the happy path or a getter.
- Leave no dead code, `TODO`, commented-out code, debug logs or unused exports.

## Privacy rules (non-negotiable)

1. The main wallet never pays for, signs, funds, receives a refund from, or shares a transaction or Jito bundle with an alias. The guard in `packages/core` enforces this on every transaction, with tests.
2. Alias keys are derived in the browser from a domain-bound signature and never leave it, except when the user explicitly exports one. No server ever sees an alias key.
3. Only rails with `hides.link = true` can fund an alias. Rails that hide only amounts are shown with that label and blocked for funding.
4. Never default a withdrawal recipient. Exits to the main wallet, any address seen this session, or the main wallet's funder are blocked.
5. The user picks a privacy level (Fast, Balanced, Max) and sees its fee, time and privacy score before confirming. Every level funds round amounts that differ from the deposit. No "max" button on funding or exit.
6. One app-wide policy for compute price, compute limit and Jito tips. No memos, names or referrers tied to a user.
7. Alias traffic uses its own RPC context. The web app loads zero third-party scripts.
8. The sponsor only pays fees and rent, for allowlisted programs, under a lamport cap. It never holds or moves user funds.
9. We never help a user get around a venue's or rail's geoblock or screening. Copy says "privacy from the public", never "untraceable" or "anonymous".
10. The privacy score and "what the chain sees" panel tell the truth, including when the answer is bad.

## Review cycle (every change, no exceptions)

Tests prove behaviour. They don't prove the code should exist. After writing, read every line of the diff and ask:
- Does this line need to exist? If removing it breaks nothing that matters, remove it.
- Is there a simpler way: fewer branches, fewer types, fewer files, reuse instead of a new helper?
- Does every test try to break something real? Delete tests that only restate the code.
- Would a new teammate understand it in one read? If not, rename or restructure.
- Could this change link a main wallet to an alias? Check every signer, fee payer, refund destination and network call.

Then get a fresh-context review of the whole package with the same questions. Fix everything it finds before moving on.

## Docs rules

- Same bar as code: short, decisive, for a purpose. Tables and bullets over prose. No filler, no repeating other docs; link instead.
- README and any public docs describe current behaviour. Change code and its doc in the same change.
- Local notes go in gitignored `.docs/`. Research goes in `.research/`, tracked only while the repo is private. Never publish either through generated docs, build contexts or a public repo.
- When a check in `.research/checks.md` runs, record the result and date there and update `design.md` if it changes the design.

## Safety

- Never push to `main`, and never force-push. Work on a branch in its own worktree (`.worktrees/<name>`), commit with Conventional Commits, and open a PR to `main` (`--assignee @me`). Merge only after a fresh-context review, and only when a maintainer merges or says an agent may.
- Never create remotes or change repo settings. A human does that.
- Never sign transactions or spend funds. The rails have no devnet, so every rail and venue check costs real money and a human runs it.
- No secrets in the repo. Keys (DFlow, Helius, Kora signer, Range) come from env vars. Never read `.env*` files.

## Before you say "done"

- Run the commands above for every package you touched. Say what you ran and what you didn't.
- Re-read your own diff as a hostile reviewer: bugs, edge cases, rounding, failure paths, wallet-to-alias leaks, anything not needed.
- Keep the diff minimal. Don't reformat, rename or "improve" code you weren't asked to touch.
