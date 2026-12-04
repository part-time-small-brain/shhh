# Research brief (shared by all research agents)

Project: private perps on Solana. The user keeps their own wallet, funds a browser-derived alias through a privacy rail (Privacy Cash first) with no on-chain link, deposits into our pool program, and trades Phoenix perps through the pool's single Phoenix account. Built for the Solana Perps and Prediction Markets hackathon (submissions close 2026-12-08 16:00 ET). Team of 2.

Current design: `design.md`. Build plan and task split: `plan.md`. How to write the program: `solana-programs.md`. `venues.md` and `threat-model.md` predate the pool design (2026-12-04); where they conflict, `design.md` and `plan.md` win. Evidence: `privacy-rails.md`, `venues.md`, `threat-model.md`. Open items to verify on mainnet: `checks.md`.

Rules for agents:
- Read real sources (docs, code, npm, program IDs). Do not answer from memory. Cite URLs for every non-obvious claim and mark each claim VERIFIED or UNVERIFIED.
- Tools: tinyfish_search / tinyfish_fetch_content first, then google_search, exa via mcp gateway, deepwiki via mcp, grep.app via mcp. Read-only. You may `git clone --depth 1` public repos into /tmp/ref/<name>. Do not install global tools. Do not edit anything outside your output file.
- No sign-ups, no wallets, no transactions.
- Output: one markdown file at the path given in your task. Dense, scannable, no filler. Lead with what changes in our design ("Design impact"), then evidence.
- Scope is our product, the rails and the venues. Do not write up other private-trading products.
