# Runbook: C4, C8, R2, G1–G4 (Privacy Cash in the web app)

A human runs this on mainnet from the web app. No pool program is needed: C4 funds the private account's wallet and C8 exits from that same wallet. Record results in `checks.md` as you go. Fees below are Privacy Cash's `/config` on 2026-12-05 (0.35% + 0.338 USDC per USDC withdrawal, 0.35% + 0.006 SOL per SOL withdrawal); the app reads them live.

## What you need

| Item | Why |
|---|---|
| Main wallet (Phantom or another Wallet Standard wallet) with 10 USDC and 0.07 SOL | 10 USDC funding deposit; SOL for its fee and the 0.03–0.05 SOL exit gas deposit |
| A fresh wallet that never touched the main wallet | C8 destination |
| Three RPC endpoints on three different providers (e.g. Helius, QuickNode, Triton) | owner, alias and exit contexts; the app compares the last two labels of each hostname and refuses matches |
| Range API key with the Risk API scope (app.range.org/keys, access by request: `checks.md` A6) | the app stops at connect without a clear screening answer |
| A host behind a proxy that sets the client's country header and `X-Forwarded-For` (Cloudflare: `CF-IPCountry`), accepting traffic from that proxy only | the screening server refuses to start without the geofence |
| A location outside the blocked countries and regions | the attestation and the geofence |

Budget: about 1.5–4.5 USDC and 0.03–0.05 SOL plus network fees. Each plan pays out 80–95% of what is left after fees, so the 10 USDC funding plan leaves 0.5–1.9 USDC in Privacy Cash, below the 2 USDC withdrawal minimum: treat it as spent. The exit plan does the same with its deposit. Of the 0.03–0.05 SOL gas deposit, 0.01 reaches the private account (it pays the private account's deposit fee; what is left of it stays there) and the rest stays in Privacy Cash under that plan. Rail fees are about 0.37 USDC per USDC withdrawal; network fees a few thousand lamports.

## 1. Servers

Screening, deployed on its own domain behind the proxy:

```bash
cd apps/server
RANGE_API_KEY=... COUNTRY_HEADER=CF-IPCountry TRUST_PROXY=1 WEB_ORIGIN=http://localhost:5173 PORT=8788 pnpm start
```

Crowd and Phoenix snapshot (no Kora, no Range, so no geofence needed), local:

```bash
cd apps/server
RPC_URL=<an RPC key not restricted to an origin> WEB_ORIGIN=http://localhost:5173 PORT=8787 pnpm start
```

Wait for `crowd-refreshed` in its log (about 3 minutes on first load): without crowd data the preview shows no score and no deposit button. This server runs no sponsor, which is fine for C4 and C8: they send no pool transactions.

## 2. Web app

```bash
cd apps/web
VITE_OWNER_RPC_URL=<provider A> VITE_ALIAS_RPC_URL=<provider B> VITE_EXIT_RPC_URL=<provider C> \
VITE_SERVER_URL=http://localhost:8787 VITE_SCREEN_URL=https://<screening domain> pnpm dev --strictPort
```

Open http://localhost:5173 with the browser's network tab recording (G2, G3). The private account is derived per origin: keep using this origin for the whole run.

## 3. C4: fund (and R2)

1. Confirm the location attestation, connect the main wallet. Screening must answer clear.
2. Sign the private-account message twice. Note its address.
3. Fund card: type `10`, pick Fast, "Preview fees and timing". The wallet signs the plan's note-key message twice. Check the preview shows one chunk, its rail fee and a score (red or yellow for Fast; it must not be missing). Note the plan id.
4. "Deposit $10.00 and start". Start a stopwatch on the click: the SDK fetches the rail's notes and builds the proof before the wallet asks to sign (R2 "notes plus proof" time = click to wallet prompt). The chunk goes out 1–3 minutes after the deposit lands; keep the tab open.
5. When the chunk shows `done`, open both transactions on an explorer:
   - Deposit: signed and paid by the main wallet only.
   - Withdrawal: paid by Privacy Cash's relayer; the main wallet appears nowhere (accounts or lookup-table accounts); the private account received exactly the round amount shown; the private account holds 0 SOL.
6. R2: notes plus proof (click to wallet prompt); signature to deposit landing (explorer time); deposit landing to withdrawal landing minus the preview's "after N min" wait, noting whether "Waiting for Privacy Cash to show the funds" appeared.
7. Record C4 (pass/fail, both signatures, amount) and R2.

## 4. C8: exit through Privacy Cash

The private account now holds the funded USDC in its wallet and no SOL.

1. Exit through Privacy Cash card: it asks for SOL first. Pick "Right away" for the test (the card explains the cost to privacy), "Preview the SOL fee", then "Deposit 0.0X SOL from your wallet and start". The main wallet deposits 0.03–0.05 SOL; 0.01 SOL arrives at the private account.
2. Paste the fresh wallet, Check this wallet. It must pass.
3. Type an amount of at least 3 USDC and no more than the private account holds (Fast needs about 2.9 USDC to plan one 2 USDC chunk), pick Fast, "Preview fees and timing", then start. The private account signs and pays its own deposit.
4. When the chunk is `done`, check on an explorer:
   - The private account's deposit: paid and signed by the private account only; the main wallet appears nowhere.
   - The withdrawal to the fresh wallet: paid by the relayer; the private account appears nowhere; exact round amount.
   - SOL the private account spent on its deposit (fee plus any new accounts). If it was above 0.005 SOL, the gas threshold in `apps/web/src/Exit.tsx` is too low: record the number.
5. Record C8 with the signatures and the SOL spent.

## 5. G1–G4

| Check | How |
|---|---|
| G1 | "What the chain sees", Look. Expect no red line; yellow for the under-an-hour Fast timing is correct. Cross-check every transaction from steps 3 and 4 on an explorer |
| G2 | Network tab, among RPC hosts: requests carrying the main wallet go only to provider A, the private account's only to provider B, the exit withdrawal and destination lookup only to provider C. Expected non-RPC hosts: the screening server (the main wallet, once), the crowd server (no addresses), and `api3.privacycash.org`, Privacy Cash's relayer, which gets both sides' rail traffic by design |
| G3 | Network tab, filter by JS: every script is served from the app's own origin |
| G4 | Exit through Privacy Cash, paste the main wallet, Check this wallet: refused. The direct exit needs a pool account, so check it the same way once the pool is live |

Record each with the date.
