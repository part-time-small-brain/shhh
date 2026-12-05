# @nameless/web

The trading app: connect wallet, derive the private account (alias), deposit, trade SOL and BTC, see positions with liquidation price, withdraw. Funding through Privacy Cash and the exit are next. Loads zero third-party scripts.

Run: `VITE_ALIAS_RPC_URL=<alias rpc> VITE_SERVER_URL=<apps/server url> pnpm dev` (or put them in `apps/web/.env.local`). The alias RPC must be a different provider and key from anything the main wallet uses. The server must run the sponsor (`/sponsor`) and serves `/phoenix`; set its `WEB_ORIGIN` to this app's origin.

- The main wallet only signs the alias message (twice) through Wallet Standard; it never appears in a trade.
- Every alias transaction is built with the sdk's `poolTransaction`, signed by the alias in the tab and paid by the sponsor.
- Orders fill within 1% of Phoenix's mark or not at all; the program clamps any limit to 5%.
- Marks come from Phoenix's perp asset map on the alias RPC, the same account the program reads.
- The alias is derived per origin: localhost and production give different accounts.
