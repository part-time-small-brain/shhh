# @nameless/web

The trading app: connect wallet, derive the private account (alias), fund it through Privacy Cash (Fast, Balanced, Max), deposit, trade SOL and BTC, see positions with liquidation price, withdraw, exit to a fresh wallet. Loads zero third-party scripts.

Run: `VITE_ALIAS_RPC_URL=<alias rpc> VITE_OWNER_RPC_URL=<main wallet rpc> VITE_SERVER_URL=<apps/server url> pnpm dev` (or put them in `apps/web/.env.local`). The alias RPC and the owner RPC must be different providers (the rail refuses the same host). The server must run the sponsor (`/sponsor`) and serves `/phoenix`; set its `WEB_ORIGIN` to this app's origin.

- The main wallet only signs the alias message (twice) through Wallet Standard; it never appears in a trade.
- Every alias transaction is built with the sdk's `poolTransaction`, signed by the alias in the tab and paid by the sponsor.
- Orders fill at most 1% from the mark shown, possibly partly; the program clamps any limit to 5% of the on-chain mark. Stale marks (older than 150 slots, as the program counts them) are labelled and block orders and withdrawals with open positions.
- Restrict the alias RPC key to this app's origin in the provider dashboard: it ships in the bundle.
- Marks come from Phoenix's perp asset map on the alias RPC, the same account the program reads.
- The alias is derived per origin: localhost and production give different accounts.
- Funding: the preview opens a rail session (the wallet signs the plan's note-key message twice) and shows each chunk, its fee and when it arrives before anything is sent. The journal in IndexedDB resumes a plan after reload; Balanced and Max need the tab open until the last chunk. What a plan leaves in Privacy Cash stays under that plan's key, so the app never clears a plan's journal. Privacy Cash only runs on mainnet: the deposit path is check C4.
- The Privacy Cash SDK and its circuits (19 MB, copied from the package at build) load only with the funding card.
- Exit: a pool withdraw straight to a fresh wallet's USDC account, sponsor-paid, no max button. Refused for the main wallet, its earliest funder we can find (oldest of its last 1,000 transactions, on the owner RPC), the private account and the sponsor, each as wallet or USDC account (`exitRefusal` in core). This exit links the private account to the destination on-chain; the main wallet stays unlinked. The exit back through Privacy Cash needs the alias to pay its own SOL (C8) and is not built.
- Privacy score: before you confirm a plan, each chunk shows how many comparable Privacy Cash deposits (at least its gross, 10 minutes to 7 days old, from the server's `/crowd`) it blends in with, minus 4 bits under an hour after the deposit, 2 under a day, 1 for the same token in and out, and zero within a fee of the deposit (`chunkBits` in core). The plan's score is its weakest chunk: green from 7 bits, yellow from 4, red below. The operator checklist from `threat-model.md` §7.3 sits under it. No score, no deposit button.
