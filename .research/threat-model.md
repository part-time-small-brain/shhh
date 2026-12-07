# 04: Deanonymization threat model for "private trading on Solana"

*Researched 2026-12-03. Flow under analysis:*
`main wallet → privacy rail (shielded pool / confidential transfer) → one-time address → browser-derived alias → perps / prediction venues → withdraw back via rail → destination`

How to read the tags:
- **VERIFIED**: I read it at the cited URL (doc date noted where the page had one).
- **VERIFIED (secondary)**: from a reputable secondary source (news, an aggregator, or a search snippet of the primary page) where I did not read the primary page.
- **UNVERIFIED**: my inference or a claim I could not confirm.
- **ANALYSIS**: my reasoning, not a sourced fact.

---

## 0. TL;DR

1. **Cryptography is rarely what breaks. User behaviour and product defaults are.** Every serious empirical study links a large share of "private" withdrawals with simple heuristics:
   - Tornado Cash: 27–46% anonymity-set reduction.
   - Railgun: 17.65% of withdrawals uniquely linked, and 40–59% anonymity-set reduction.
   - Privacy Pools v1: 14.4% of withdrawals go to the depositing address, and 9.8% are identified by unique amounts.
   - Starknet STRK20: 40.4% of withdrawal legs are *certainly* linkable.

   No academic study of Privacy Cash or Umbra on Solana exists yet. We should assume the same heuristics work there, and better: Solana pools are small and timestamps are sub-second.
2. **The Solana-specific leak is SOL for fees and rent.** A fresh alias holds no SOL. Whoever pays its first fee, its token-account rent, or its venue-account rent (around 0.035 SOL on Drift) becomes a public, permanent edge. The same applies to whoever receives the rent refund when an account closes. Alias SOL must come out of the rail or from a relayer, never from the main wallet, a CEX, or our own shared paymaster.
3. **The anonymity set is small.** Privacy Cash TVL was about **$1.6M on 2026-12-03** (VERIFIED (secondary): PriFi, from DefiLlama). A $25k deposit followed by a $24.8k alias funding has almost no crowd to hide in. Users need amount splitting, round denominations and time in the pool. We need to *show* this honestly with a per-action privacy score.
4. **Most real deanonymizations come from off-chain observers, not the chain.** These include:
   - RPC providers that see one IP query both the main wallet and the alias.
   - Rail relayers and indexers. Privacy Cash's indexer learns which note you are about to spend.
   - Helius's default server-side prover, which sees the plaintext.
   - Venue frontends running analytics.
   - KYC venues: DFlow/Kalshi "Proof" binds a KYC identity to the wallet.
   - Our own backend.
5. **Compliance: be a non-custodial interface with screening, geo-blocks and opt-in disclosure.** That is how Umbra, Privacy Cash and Privacy Pools frame themselves. The US mixer climate eased in 2025–26:
   - OFAC delisted Tornado Cash on 2025-03-21.
   - FinCEN withdrew its §311 mixing NPRM on 2026-10-06.
   - However, Roman Storm is convicted on one count and faces retrial on 2027-04-26, and the Samourai founders got 5 and 4 years.

   Separately, the CFTC has named prediction-market insider trading an enforcement priority, and "anonymous prediction-market trading" is exactly what it worries about. The pitch must be "privacy from the public, not from the law".

---

## 1. System, actors and adversaries

```
[Main wallet W] --(1) public deposit--> [Rail pool P] ==(2) hidden== [note/UTXO]
      |                                                   |
      |                                      (3) relayed withdraw (public: dest, token, amount)
      v                                                   v
  RPC / wallet ext / our app                  [one-time addr O] --(4)--> [Alias A (browser key)]
                                                                              |
                                               (5) venue accounts, deposits, orders (all public)
                                                                              v
                                               [Jupiter Perps / Drift / Jupiter Predict / DFlow-Kalshi]
                                                                              |
                                               (6) withdraw from venue -> re-shield into P (public deposit by A)
                                                                              |
                                               (7) relayed withdraw to destination D (public)
```

Adversary classes, from cheapest to most powerful:

| # | Adversary | Sees | Typical capability |
|---|---|---|---|
| A1 | **Public chain analyst** (Solscan user, copy-traders, journalists, ethprivacy.tools-style researchers) | All on-chain data: fee payers, amounts, slots, token accounts, positions | Heuristics in §2. Free and cheap. |
| A2 | **Analytics firms** (Chainalysis, Elliptic, TRM, Range, Arkham) | A1, plus labelled entities, CEX KYC partnerships, cross-chain graphs, proprietary demixing | Labels the pool as a mixer. Applies demixing heuristics with confidence scores. Exposure scoring makes CEXs flag users. |
| A3 | **Rail operator** (relayer, indexer, prover, screening vendor) | IP, timing, depositor address (screening), the note being spent (indexer), plaintext (server-side prover) | Can link deposit and withdrawal directly if it logs. Subpoenable. |
| A4 | **RPC / wallet provider** (Helius, Triton, OrbitFlare, Phantom backend) | IP, plus every address queried and tx submitted, per API key | Links W and A if the same browser or IP queries both. |
| A5 | **Venue** (frontend, API, keeper, KYC provider) | Alias address, IP, cookies and analytics IDs, KYC (DFlow Proof) | Knows who the alias is if KYC'd. Cookies link sessions. |
| A6 | **Our own app** (frontend host, any backend/proxy, error reporting) | Everything A3–A5 see, if we're careless | We become the single deanonymizer. Subpoenable. |
| A7 | **Network observer / ISP / browser** (extensions, fingerprinting scripts) | IP and timing correlation; wallet-extension probing | Global passive adversary: out of scope, but must be stated. |
| A8 | **Law enforcement** | Subpoenas to A2–A6, CEX KYC, venue records | Combines all of the above. CFTC and DOJ actively pursue prediction-market insiders. |

---

## 2. Evidence: how mixer and shielded-pool users actually get deanonymized

### 2.1 Empirical studies

| Study | Protocol | Key result | Heuristics that worked | Status |
|---|---|---|---|---|
| Béres et al., "Blockchain is Watching You" (arXiv 2005.14051, 2020/21) | Tornado Cash | Strong deposit↔withdraw linking heuristics. Time-of-day and fee-based user profiling. Value-fingerprinting attack on confidential overlays. | Gas-price fingerprint (wallets default to whole-Gwei values), time-of-day activity, address reuse | VERIFIED: https://arxiv.org/abs/2005.14051 ; gas detail VERIFIED (secondary): https://theblock.co/news/ecosystems/2020-06-03-some-users-of-the-ethereum-mixer-tornado-cash-are-accidentally-blowing-their-cover-according-to-new-research-67331 |
| Wang et al., "On How ZKP Blockchain Mixers Improve, and Worsen User Privacy" (WWW '23) | Tornado (ETH), Typhoon (BSC) | Anonymity set reduced on average by **27.34% (ETH) and 46.02% (BSC)** | Address match, unique gas price, linked addresses, multi-denomination, reward-mining claims | VERIFIED: https://arxiv.org/abs/2201.09035 |
| Tutela (Wu et al., 2022) | Tornado | Open-source tool; address reuse, linked ETH addresses, unique gas price, multi-denomination, TORN mining | as left | VERIFIED (secondary): https://smartcontractresearch.org/t/research-summary-tutela-an-open-source-tool-for-assessing-user-privacy-on-ethereum-and-tornado-cash/2287 |
| Cristodaro et al., cross-chain Tornado (arXiv 2510.09433) | Tornado on ETH, BSC, Polygon | 5.1–12.6% linked by address reuse and transactional linkage. A **FIFO temporal-matching** rule adds 15–22 percentage points. Over $2.3B linked. | FIFO timing | **Paper WITHDRAWN** by the author on 2025-11-18 ("mistakes in the references"). Treat the numbers as indicative only. https://arxiv.org/abs/2510.09433 |
| Soleti, Gangwal, Conti, "Attacking Anonymity Set in Tornado Cash via Wallet Fingerprints" (ACM SAC 2025) | Tornado | Wallet software fingerprints, independent of user behaviour, cluster depositors and withdrawers | Wallet fingerprint | VERIFIED (abstract): https://thesis.unipd.it/handle/20.500.12608/64782 |
| Huseynov, Shahzaib, Seres, Tapolcai, "A Tattered Cloak of Invisibility" (arXiv 2606.25926, Jun 2026) | Railgun (ETH) | **17.65%** of withdrawals uniquely linked. Knapsack median loss **3.42 bits**. **50%** of identified users withdraw within 1 day. Only 15% of deposited ETH stayed in the pool (most use it as a mixer). | Address reuse (6.10%), direct transfer between deposit and withdraw addresses (8.98%), **gas-payer reuse (2.20%)**, knapsack sums, amount digit fingerprints | VERIFIED (summary page): https://emergentmind.com/papers/2606.25926.md |
| Guo, Chaliasos, Feng, Xu, "The Anonymity Gap" (arXiv 2608.22987, Aug 2026) | Railgun (4 deployments) and Hinkal (5 pools) | 186,356 unshield spends. Mean anonymity-set reduction of **40.1–59.0%** using non-heuristic protocol constraints. **1,228 singletons.** | Public token constraints (strongest), tree number, proof roots, value constraints | VERIFIED: https://arxiv.org/abs/2608.22987 |
| "How private is Privacy Pools?" (unhappyben / ethprivacy.tools, Aug 2026) | Privacy Pools v1 (ETH) | 6,333 deposits and 7,944 withdrawals. **14.4%** withdraw to the depositing address. **9.8%** identified by unique amounts (median 11.6 bits). **8.3%** withdraw within 5 minutes of an ASP root update, shrinking the crowd to about 9. **73%** of relayed withdrawals use one relayer. 31% of deposits come from fresh single-use wallets, one in eight funded by CEX hot wallets. Time-of-day leaks about 1 bit per tx. | Address reuse, unique amounts, funding source, approval rush, relayer concentration, timing | VERIFIED: https://x.com/unhappyben/article/2087565624042004691 and https://ethprivacy.tools/how-private-is-privacy-pools |
| "How private is Starknet's built-in privacy?" (ethprivacy.tools, 2026) | StarkWare STRK20 | **40.4%** of withdrawal legs certainly linkable; median withdrawal leaks 10.9 of 11.8 bits. **83%** of legs pay an address that itself deposited (the SDK autofills the recipient). Round trips with a median of 91 s. "Send max" lets the withdrawal plus fee equal the deposit exactly. A balance equation solves hidden note amounts. 16.1% of deposits were preceded by an inbound transfer of the exact amount. | Product defaults, send-max, balance equation, funding-amount match | VERIFIED: https://ethprivacy.tools/how-private-is-strk20 |
| Torres et al., "Is Your Wallet Snitching On You?" (USENIX Sec '23) | Web3 frontends and wallets | 1,325 of the top 100K sites probe installed wallets. **More than 2,000 leaks of wallet addresses to third parties across 211 dApps**, and more than 300 leaks across 13 wallets. | Browser and wallet fingerprinting, analytics scripts | VERIFIED: https://www.usenix.org/conference/usenixsecurity23/presentation/torres |
| "The Masks We (Think We) Wear" (PoPETs 2026) | Browser-extension wallets | Wallets inject providers into cross-origin iframes, which enables passive cross-site tracking and possibly real-world deanonymization without user interaction | Extension fingerprinting | VERIFIED (secondary, PDF snippet): https://crysp.petsymposium.org/popets/2026/popets-2026-0094.pdf |
| tornado-demix (PyPI, Nov 2026) | Tornado | Open-source toolkit that links depositors to likely withdrawal addresses with evidence bands | as above | VERIFIED (secondary, search snippet): https://pypi.org/project/tornado-demix/2.21.0 |

**Solana-specific studies:** I found **no academic deanonymization study of Privacy Cash, Umbra or Helius Rings** (searched 2026-12-03). The closest material is the protocol docs' own "how privacy is lost" pages (§3.2), Dune dashboards and analytics vendors' labels. ANALYSIS: Solana conditions make the classic heuristics *stronger*:
- Pools are smaller (Privacy Cash at about $1.6M TVL).
- Slot timestamps are about 400 ms apart.
- Fee payers are explicit: the first signer.
- Wallets and apps set distinctive compute-budget values.

### 2.2 Industry heuristics (what analytics vendors say they do)

| Vendor | What's documented | Tag |
|---|---|---|
| **Chainalysis** | The DS product advertises "custom tools such as **demixing scripts** and mutual counterparty analysis". Chainalysis itself ran a Tornado relayer in 2022 (court documents, cited by Storm). | VERIFIED (secondary): https://chainalysis.com/product/ds ; https://www.theblock.co/news/regulation/2026-08-26-tornado-cash-roman-storm-retrial-april-2027-412761 |
| **Elliptic** | Records each Tornado pool as a separate entity with its own rule. Flags addresses by *behaviour* before attribution (for example, "acts like a mixer"). Says about a third of deposits into TC's 100-ETH pool over the last 6 months drew more than half their funds from illicit sources. Pushes "proof of innocence" checks for compliant pools. Traced about $1.2M of Binance-hack funds into **Privacy Cash** live (2026-11-03/04). | VERIFIED: https://elliptic.co/insights/ai-agents-can-now-use-a-crypto-mixer (2026-10-15); https://solanacompass.com/news/privacy-cash-pauses-deposits-after-elliptic-traces-12m-in-binance-hack-funds-to-its-pools (2026-11-04) |
| **Arkham** | Entity page for **Privacy Cash** (pools, deposits, withdrawals). Claims more than 3.5B address labels and 800k entities, and to have "deanonymized over 90% of HyperEVM volume". Launched mixer tracking pages (Wasabi, Samourai) in Nov 2026. Posted a bounty for Solana mixer research on Superteam. | VERIFIED (secondary): https://arkm.com/explorer/entity/privacy-cash ; https://info.arkm.com/announcements/hyperevm-is-now-on-arkham ; https://superteam.fun/earn/listing/solana-mixers/ |
| **Range** (Solana-native) | Risk API v1/v2/v3: address severity with `attribution`, `exposure` and `behaviour` signals; sanctions and blacklist check; payment risk; unsigned-tx scan. An "Onchain Risk Verifier" lets a Solana program verify a backend-signed Ed25519 attestation (60 s freshness, signer binding). Screening partner for **Umbra, Cloak and Helius Privacy Rings**. | VERIFIED: https://docs.range.org/risk-api/risk-introduction (2026-11-10); https://docs.range.org/risk-api/guides/onchain-risk-verifier (2026-11-09); https://range.org/blog/how-cloak-screens-for-sanctioned-addresses-before-its-privacy-layer-applies |
| **TRM** | Tracks TC usage (for example, TC funding a DeFi governance takeover, Jun 2026). No Solana demixing method is published. | VERIFIED (secondary): https://trmlabs.com/resources/blog/the-top-takeover-tornado-cashs-latest-chapter ; methods UNVERIFIED |
| **CipherOwl** | Screens depositor wallets for the Privacy Cash relayer. Binance-hack addresses were blocked after the Nov 2026 pause. | VERIFIED: https://privacycash.mintlify.app (doc 2026-10-06); reopening VERIFIED (secondary): https://prifi.info/protocols/privacy-cash |

**What this means for our users:** a deposit into Privacy Cash or Umbra is public and **labelled**. The main wallet now has "mixer exposure" in vendor graphs, and some CEXs will flag or hold funds that touch it. Privacy Cash's own docs warn that CEXs and Revolut may need manual processing (VERIFIED: https://privacycash.mintlify.app). The *outbound* side carries the same label: the destination D receives from a known mixer program.

---

## 3. Threat matrix for our flow (Solana-specific)

Severity: **H** means a single occurrence links W↔A with near certainty. **M** shrinks the anonymity set substantially. **L** costs about 1–2 bits or only helps when combined with other leaks.

### 3.1 Stage-by-stage

| Stage | Leak vector | Who sees | Sev | Solana detail | Mitigation |
|---|---|---|---|---|---|
| (1) Deposit W→P | Deposit is public: W, token, amount, slot | A1+ | by design | Privacy Cash, Umbra and Helius-ring deposits all show source, token and amount (VERIFIED: Helius overview; Umbra visibility). | Accept it. Round denominations. Deposit more than needed and leave it there. |
| (1) | **Funding W right before the deposit** with the exact amount (CEX→W→P) | A1, A2 | M–H | 16.1% of STRK20 deposits had an exact-amount inbound within 24 h; 1 in 8 fresh PP depositors were funded by CEX hot wallets. | Warn if W's last inbound matches the deposit amount. Recommend depositing from an aged wallet balance. |
| (1) | Rail screening | A3 (CipherOwl / Range) | — | Privacy Cash's relayer screens the depositor via CipherOwl (VERIFIED). | Fine. It is part of our compliance story. |
| (1) Umbra only | **Registration publicly binds** the main wallet (fee payer) to the platform wallet and identity commitment | A1 | by design | VERIFIED: https://docs.umbraprivacy.com/privacy/leaks (2026-10-15) | Never withdraw to either of those wallets. |
| (2) In pool | Tiny pool or token tree; rare token | A1 | M–H | Privacy Cash has a separate Merkle tree per token since Dec 2025 (VERIFIED (secondary): PriFi), so the USDC set is not the SOL set. Umbra shares one tree across tokens per pool index (VERIFIED: Umbra anonymity-set doc). | Prefer SOL/USDC. Show the per-token crowd size. |
| (2) Helius default Ring | **Sender and recipient are PUBLIC**; only asset and amount are hidden | A1 | **H** | Default Ring = confidentiality, not anonymity. Anonymous Custom Rings were "in audit, targeting Q4 2026" (VERIFIED: https://solana.com/docs/finance/privacy, Oct 2026). Same for Token-2022 Confidential Balances, which only hide amounts (VERIFIED). USDC/USDT mints don't support CB (VERIFIED). | **Do not offer the Default Ring or CB as an "unlinkability" rail.** Label them "amount-hiding only". |
| (3) Withdraw P→O/A | Amount/time match with the deposit (FIFO, knapsack, unique digits, "send max") | A1, A2 | **H** | Privacy Cash allows arbitrary amounts (Tornado-Nova-style UTXO). Fee is 0.35% plus 0.006 SOL per recipient (VERIFIED), so `deposit × 0.9965 − 0.006` is a recognisable pattern. | Randomized split amounts that differ from the deposit, round figures, minimum delay, no "max" button. Use the private swap to change asset. |
| (3) | Self-submitting the withdrawal (W or A as fee payer) | A1 | **H** | Railgun: gas-payer reuse links 2.2%. Umbra: "submitting the withdrawal yourself puts your wallet on chain as fee payer" (VERIFIED). | Relayer only. The Privacy Cash relayer signs withdrawals (VERIFIED). |
| (3) | **Indexer learns which note you spend** | A3 | H (operator-side) | PriFi, citing auditors: Privacy Cash's indexer that supplies Merkle proofs learns "which note a user is about to spend". The terms of use reserve the right to log transaction metadata. (VERIFIED (secondary): https://prifi.info/protocols/privacy-cash) | Fetch the full tree and build proofs locally if the SDK allows (UNVERIFIED). Otherwise disclose: "the Privacy Cash operator could link you". |
| (3) | **Server-side proving** sees the plaintext | A3 | H (operator-side) | Helius Rings: "The RPC provider generates the ZK proof by default"; local proving is possible (VERIFIED: https://helius.dev/docs/privacy/concepts/overview, 2026-11-23). Privacy Cash proves client-side (VERIFIED). | Force local proving where offered. |
| (3)→(4) | One-time address O, then alias A | A1 | L | On Solana, O→A is just another public hop. It adds nothing unless O is a program/PDA. | Withdraw straight to A, or to O under the same key derivation. Don't pretend the hop adds anonymity. |
| (4) Alias gas | **Who paid A's first SOL / fee / ATA rent** | A1 | **H** | The fee payer is the first signer and is public. An ATA costs 0.00203928 SOL of rent (standard SPL token account rent). A Privacy Cash audit finding "let users make the relayer pay token account costs" was marked won't-fix (VERIFIED (secondary): PriFi), which implies the relayer pays the ATA on SPL withdrawals. Umbra's relayer can create the destination ATA for a fee (VERIFIED: Umbra relayer doc). | Get SOL into A via a **separate SOL withdrawal from the rail**. Never fund A from W, a CEX or a shared app paymaster (see Kora below). |
| (4) | Shared app fee payer (Kora paymaster we run) | A1, A6 | M | Kora co-signs as fee payer (VERIFIED: https://solana.com/docs/tools/kora/getting-started). Every alias then shares our fee payer, which clusters "users of this app" (a tiny set during a hackathon), and our node logs alias plus IP. | Avoid it, or use it only as an explicit "convenience mode" with a lower score. |
| (5) Venue account | **Venue-account rent payer** | A1 | **H** | Drift account rent is about 0.035 SOL, reclaimable (VERIFIED (secondary): docs.drift.trade wallet FAQ snippet, 2026-02-27). `InitializeUser` has separate `authority` and `payer` signers (VERIFIED: docs.rs drift-idl). If W is `payer`, it's a hard link. | A pays its own rent. |
| (5) | **Rent refund destination on close** | A1 | **H** | Closing a token or venue account sends the lamports to a chosen destination. Sending it to W is a hard link. ANALYSIS. | Always refund to A, then re-shield. |
| (5) | Referral / memo / name fields | A1, A5 | M–H | Privacy Cash `withdraw({referrer})` (VERIFIED: SDK doc). Drift `initializeUserAccount(subAccountId, name, referrerInfo)` (VERIFIED (secondary): Drift SDK docs). | Never put user-linked referrers or names in. Use one app-wide referrer or none. |
| (5) | **KYC venue** | A5, A8 | **H vs venue** | DFlow/Kalshi: "Any wallet used to trade … must be verified with Proof … ties your KYC'd identity to that specific wallet" (VERIFIED (secondary): QuickNode guide). Jupiter Predict: no KYC documented, but US and South Korea IPs are blocked (VERIFIED: https://developers.jup.ag/docs/prediction, 2026-10-19). Jupiter Perps: no KYC (VERIFIED (secondary): dexsheet, checked 2026-11-17). | Exclude Kalshi-via-DFlow markets from "private" mode, or label them "private from the public, not from Kalshi". |
| (5) | Public alias profile | A1 | by design | Jupiter Predict exposes `GET /profiles/{ownerPubkey}/pnl-history` and social features (VERIFIED: Jupiter docs). | State clearly that the alias's positions and P&L are public; only ownership is hidden. |
| (6) Trading | **Cross-venue / mirror correlation**: same market, direction, size or time on W (or another known wallet) and A | A1, A2 | M–H | Position PDAs are public on Jupiter Perps and Drift. ANALYSIS. | "Mirror-trade detector": warn if W has an open same-direction position on the same market. Add size and time jitter. |
| (6) | Behavioural fingerprint over time (time-of-day, leverage, TP/SL distances, size grid) | A1, A2 | L→M (accumulates) | About 1 bit per tx from time-of-day (PP study); Béres time-of-day profiles. | Rotate aliases. Don't reuse one alias for months. |
| (6) | Tx-construction fingerprint: compute-unit price/limit, Jito tip value, ALTs, durable nonces, ix ordering | A1 | L–M | Solana analogue of the gas-price heuristic. Jito tips go to 1 of 8 shared tip accounts, minimum 1,000 lamports (VERIFIED (secondary): soltidy; VERIFIED: Jito docs that the tip can be any transfer to the tip accounts). ANALYSIS: an unusual constant tip clusters our users; **co-bundling a W tx and an A tx in one Jito bundle is an atomic hard link.** | One app-wide fee policy for every user. Never bundle W and A. Never use ALTs or nonce accounts created by W. |
| (7) Exit | Withdraw to W or a known address | A1 | **H** | 14.4% of PP v1 users did this; 83% on STRK20 because of SDK defaults; Privacy Cash `withdraw()` **defaults the recipient to your own wallet** (VERIFIED: https://privacycash.mintlify.app/sdk/withdraw). | Never default the recipient. Hard-warn (red) if it equals W or any address seen in this session. |
| (7) | Re-shield amount = funding + P&L, then exit ≈ deposit + P&L | A1 | M | Knapsack and balance equation (Railgun, STRK20). | Let funds rest. Split exits. Don't exit the exact cumulative balance. |
| (7) | Re-shield from A is a public deposit *by A* | A1 | L | Fine. A is already public. | — |

### 3.2 Off-chain / metadata vectors

| Vector | Detail | Sev | Mitigation |
|---|---|---|---|
| **RPC sees W and A from one IP or API key** | The RPC endpoint "sees your IP address and every single query" (VERIFIED (secondary): https://solanahub.de/en/knowledge/solana-rpc-explained). Our app is likely to use one Helius/OrbitFlare key for both W and A calls. | **H** (A4/A6) | Separate RPC contexts for W and A (different provider or key). Route A traffic through a no-log proxy, or a user-supplied RPC, or Tor/Nym (`solmix` exists: https://forum.nym.com/t/solmix-solana-json-rpc-through-the-nym-mixnet-local-gateway-cli/2667, VERIFIED (secondary)). Phantom proxies RPC IPs for its own traffic (VERIFIED (secondary): https://phantom.com/learn/blog/how-phantom-protects-privacy), but our app's direct RPC calls bypass that. |
| Relayer sees IP plus destination | PP: 73% one relayer; "hope they don't log" (VERIFIED). | H (A3) | VPN/Tor advice. Different network identity for the exit session. |
| Rail indexer query patterns | Umbra serves the *same* event feed to everyone; the client decrypts locally (VERIFIED: Umbra metadata doc). Privacy Cash's indexer serves Merkle proofs per note (see §3.1). | M–H | Prefer download-all designs. |
| Venue frontend analytics | Torres et al.: 2,000+ address leaks to third parties. A user who ever opened jup.ag with W in the same browser has analytics IDs and cookies that can link to A. | **H** (A5) | Trade through **APIs/SDKs from our app**, never by opening venue frontends with A. Our app ships with **zero third-party scripts** (no GA, Segment or Sentry carrying addresses). |
| Wallet extension | If the user imports A into the same Phantom profile, the wallet vendor sees both addresses. Extension probing fingerprints the browser (PoPETs 2026). | M–H | A lives only in our app (in-memory or IndexedDB key) and signs locally. Never "export alias to Phantom". |
| Alias key derivation | Derived from a W signature over a fixed message (Privacy Cash does the same: VERIFIED). Anyone who phishes that signature derives A, which means theft *and* deanonymization. | H | Domain-bound message (include origin, version, index). Optional user passphrase as salt. Warn that "this signature is your private account". |
| Our backend | Built 2026-12-05. The sponsor sees A and the user's IP on every sponsored tx. No server of ours sees W: the sanctions check runs in the browser against OFAC's sanctioned Solana addresses, pinned in the app (Range was dropped the same day: its API is institution-only). The operator or the proxy in front of the sponsor (Cloudflare) can only link W↔A by joining the IP with another party's logs (an RPC provider's or the rail relayer's). | M | No IP or address logs; publish a no-logs statement. |
| Network observer | Timing correlation of the user's connections. | L–M | Out of scope; state it. |

---

## 4. The rails as privacy primitives (for the "pick your rail" UX)

| Rail | Unlinkability W↔A? | Public at the edges | Operator learns | Fees / mins | Compliance hooks | Sources |
|---|---|---|---|---|---|---|
| **Privacy Cash** (program `9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD`, upgrade authority = Squads multisig) | **Yes** (Groth16, Tornado-Nova style, arbitrary amounts, one tree per token) | Deposit: W, token, amount. Withdraw: dest, token, amount; the relayer signs. | Relayer: depositor (screening), IP. Indexer: the note being spent. ToS allows metadata logging. | Deposit 0. Withdraw **0.006 SOL per recipient + 0.35%**. Private swap 0.008 SOL + 0.35% + Jupiter fee. Bridge +0.1% NEAR. | CipherOwl screening at deposit. Paused deposits 2026-11-04 after Elliptic traced Binance-hack funds; reported reopened by 11-07. | VERIFIED: https://privacycash.mintlify.app (2026-10-06), /sdk/withdraw; program ID VERIFIED (secondary) via SDK constants and PriFi deploy tx; TVL about $1.6M (VERIFIED (secondary): PriFi, 2026-12-03) |
| **Umbra / Nimbus** (Arcium MPC + ZK) | **Yes**, inside the pool; withdrawals via relayer | Registration binds W to the platform wallet. Deposit is attributable. Withdraw shows dest, token, amount. Relayer tip token and amount are public. | Relayer: IP. "Recipient learns the sender" on private sends. | Protocol fee plus relayer tip (live-priced; relayer can create the destination ATA for a fee) | Perimeter screening (Range, CipherOwl), "registered recipients (KYP)", granular viewing keys, geo-blocking | VERIFIED: https://docs.umbraprivacy.com/privacy/visibility, /privacy/leaks, /docs/fees/relayers (2026-10); https://www.umbraprivacy.com |
| **Helius Privacy Rings: Default Ring** (live 2026-11-10) | **No**: sender and recipient public; asset and amount hidden | Everything except asset and amount | RPC proves server-side by default and so sees the plaintext. Delegated decryption shares the viewing key. | n/a | Default Ring has no auditor. Custom Rings: auditor keys and policy, with Range compliance flows. | VERIFIED: https://helius.dev/docs/privacy/concepts/overview, /encryption (2026-11-13/23); https://solana.com/docs/finance/privacy |
| **Helius Custom anonymous Ring** | Yes (relayer submits) | — | Delegated decryption only, so the provider can view balances | n/a | Auditor key | Status "in audit, Q4 2026 target" (VERIFIED, Oct 2026). Mainnet availability today is UNVERIFIED. |
| **Token-2022 Confidential Balances** | **No** (amounts only); USDC/USDT unsupported | Owners and accounts public | Optional mint auditor key | — | Auditor ElGamal key; issuer approval (PYUSD/USDG manual) | VERIFIED: https://solana.com/docs/finance/privacy |

ANALYSIS, for our UX:
- Privacy Cash and Umbra are the only rails that give **W↔A unlinkability** on mainnet today.
- Helius Default Ring and Confidential Balances must be labelled **"hides amounts, not who"**.

---

## 5. Known mitigation patterns

| Mitigation | Who uses it | What it fixes | Cost / caveat | Source |
|---|---|---|---|---|
| Fixed denominations | Tornado Cash | Amount fingerprinting | UX, and multi-denomination users leak (Wang) | VERIFIED (studies above) |
| Common-amount advice, "money at rest", swaps to add noise | Privacy Cash docs | Amount and timing matching | Advisory only | VERIFIED: https://privacycash.mintlify.app/documentation/user-docs/privacy-tips |
| Split withdrawals over days, vary amounts, wait at least a day | Privacy Cash SDK docs | Knapsack, FIFO | Advisory only | VERIFIED: /sdk/withdraw |
| Relayers (fee payer is not the user) | Privacy Cash, Umbra, PP, Tornado | Gas-payer linkage | Relayer sees IP; concentration (73% one relayer in PP) | VERIFIED |
| Fixed tx shape with dummy notes | Umbra (3-in/3-out, dummy notes, fee commitments every tx) | Counting inputs and outputs | — | VERIFIED: https://docs.umbraprivacy.com/privacy/anonymity-set |
| Download-all note discovery | Umbra | Indexer learning your notes | Bandwidth | VERIFIED |
| Association sets plus ragequit | Privacy Pools (0xbow ASP) | Compliance without de-anonymizing; illicit deposits excluded | The ASP can shrink the set to one or halt withdrawals (it did for 2 h); approval-rush leak | VERIFIED: https://l2beat.com/privacy/projects/privacy-pools (2026-11-03) |
| Viewing keys / selective disclosure | Umbra (granular by time, mint, address), Helius (tx viewing key, auditor key), STRK20 (single auditor key, criticized) | Compliance and tax without a public link | A single permanent auditor key becomes a honeypot (ethprivacy STRK20 critique) | VERIFIED |
| Perimeter screening | Privacy Cash (CipherOwl), Umbra (Range, CipherOwl), Cloak (Range, in program) | Keeps hack funds out and protects the set's reputation | Screening fails sometimes (Binance-hack funds got in) | VERIFIED |
| In-pool yield and multi-asset pools | PP v2 (live 2026-10-20) | Smudges amount fingerprints | — | VERIFIED (secondary): https://etherworld.co/privacy-pools-v2-brings-private-payments-onchain |

---

## 6. Compliance and legal angles for a hackathon product

### 6.1 Timeline (US-centric)

| Date | Event | Tag |
|---|---|---|
| 2022-08-08 | OFAC designates Tornado Cash | VERIFIED (secondary): Chainalysis / TRM |
| 2024-11-26 | Fifth Circuit, *Van Loon v. Treasury*: immutable smart contracts aren't "property" under IEEPA | VERIFIED: https://www.ca5.uscourts.gov/opinions/pub/23/23-50669-CV0.pdf (date per listing) |
| 2025-03-21 | Treasury **delists** Tornado Cash (Semenov stays sanctioned) | VERIFIED: TRM blog; court filing https://storage.courtlistener.com/recap/gov.uscourts.txwd.1211705/gov.uscourts.txwd.1211705.107.0.pdf |
| 2025-04 | DOJ "Ending Regulation by Prosecution" memo: won't charge regulatory violations such as unlicensed money transmission in digital-asset cases | VERIFIED (secondary): Mayer Brown |
| 2025-08-06 | Roman Storm **convicted of conspiracy to operate an unlicensed money transmitting business**; jury hung on money laundering and sanctions | VERIFIED: https://mayerbrown.com/en/insights/publications/2025/08/the-tornado-cash-trials-mixed-verdict-implications-for-developer-liability |
| 2025-11-06 / 11-19 | Samourai founders Rodriguez (5 yrs) and Hill (4 yrs) sentenced; $250k fines each | VERIFIED (secondary): DOJ SDNY release via search snippet; The Block. Exact plea count UNVERIFIED (sources conflict). |
| 2026-02-25 | CFTC Enforcement **Prediction Markets Advisory** (Kalshi cases: candidate trading on own race; YouTube editor with MNPI) | VERIFIED: https://www.cftc.gov/PressRoom/PressReleases/9185-26 |
| 2026-03-31 | CFTC DoE Director Miller names **prediction-market insider trading one of 5 enforcement priorities**: "We are watching." | VERIFIED: https://gtlaw.com/en/insights/2026/4/prediction-markets-a-cftc-enforcement-update |
| 2026-05-22 | House Oversight (Comer) probe of Kalshi and Polymarket insider trading, citing "the anonymity it affords users" | VERIFIED: https://cnbc.com/2026/05/22/kalshi-polymarket-comer-insider-trading-probe-congress.html |
| 2026-08-26 | Storm retrial set for **2027-04-26**; acquittal motion still pending | VERIFIED: https://www.theblock.co/news/regulation/2026-08-26-tornado-cash-roman-storm-retrial-april-2027-412761 |
| 2026-08-28 | CFTC orders White House teleprompter operator Perez to pay $172k for mention-market insider trading (Kalshi assisted) | VERIFIED: https://cftc.gov/PressRoom/PressReleases/9289-26 |
| 2026-09-15 | CLARITY Act (which carries the Blockchain Regulatory Certainty Act, a non-custodial developer shield) **fails Senate cloture 49–50**; not law | VERIFIED (secondary): https://crypto.news/the-clarity-act-faces-a-new-congress-after-its-49-50-senate-defeat ; BRCA text: https://crypto.news/clarity-act-merged-draft-what-is-in-it |
| 2026-10-05/06 | FinCEN **withdraws** the 2023 §311 "CVC mixing" NPRM and the 2020 unhosted-wallet NPRM, while saying it still watches mixers as a risk indicator | VERIFIED: https://www.moneylaunderingnews.com/2026/11/fincen-withdraws-proposed-unhosted-wallet-and-cvc-mixing-rules/ ; https://www.govinfo.gov/content/pkg/FR-2026-10-06/pdf/2026-20429.pdf |
| 2026-11-04 | Privacy Cash pauses deposits after Elliptic traces about $1.2M of Binance-hack (DPRK) funds into it | VERIFIED: solanacompass |

### 6.2 How the rails frame compliance

- **Umbra:** "Perimeter Screening. Registered Recipients. Granular Self Disclosure. Self Custody." VERIFIED.
- **Privacy Cash:** "Privacy is for everyone, but not for criminals"; screening via relayer; paused deposits during the hack. VERIFIED.
- **Privacy Pools:** association sets plus public ragequit. VERIFIED.
- **Helius Rings:** default ring permissionless; Custom Rings for "custom compliance with auditor access". VERIFIED.

### 6.3 What this means for us (ANALYSIS, not legal advice)

1. **Stay non-custodial and fee-free on the mixing step.** We never hold user funds or keys and never run a relayer that takes fees. Storm's conviction was for *unlicensed money transmission*, and DOJ's 2025 memo de-prioritizes that charge, but SDNY kept going. The BRCA shield isn't law.
2. **Screen W before we help it deposit.** Built 2026-12-05: the browser refuses W, its shared accounts and its earliest funder, and any exit destination, when on OFAC's sanctioned Solana addresses (0xB10C's MIT extract of the SDN list, pinned in `packages/core` and refreshed before each deploy). Range's API is institution-only, and a browser check means no server sees W. The rails screen too (Privacy Cash's relayer, via CipherOwl), which gives defence in depth and a good pitch line.
3. **Geo-block.** At minimum the US and South Korea for Jupiter Predict (the venue blocks them itself), the OFAC countries, and every venue's own list. **Do not tell users to VPN around geo-blocks.** Our VPN/Tor advice is for privacy from operators. Say so explicitly; Polymarket's terms forbid VPN circumvention (VERIFIED (secondary): degenbench). Built 2026-12-05: the geofence reads only the proxy's country header, so Crimea, Donetsk, Luhansk and the occupied parts of Kherson and Zaporizhzhia can report as UA and get through; only the app's connect attestation covers them.
4. **Prediction markets and insider trading.** The ToS forbids trading on MNPI. Consider disabling private mode for high insider-risk categories (mention markets, military or geopolitical strikes); nice-to-have. Offer **user-held selective disclosure**: an exportable signed proof linking W→A (deposit tx, withdraw tx, alias key signature) for tax or an auditor. Pitch line: "private from the public, accountable to the law".
5. **No KYC venue in private mode** (DFlow/Kalshi), or label it clearly. KYC'd private trading is fine (privacy from copy-traders), but it isn't anonymity.
6. **Marketing language.** Never say "untraceable", "launder", "mixer" or "anonymous". Use "privacy from copy-traders, front-runners and doxxing".

---

## 7. Recommendations for our 5-day build

### 7.1 Must-have (prioritized)

| # | Mitigation | Fixes | Effort |
|---|---|---|---|
| M1 | **Alias isolation.** Fresh alias per "private session" from `ed25519(hash(sig_W("<origin> private-alias v1 #i")))`, with a domain-bound message; key kept in the app only; never import to an extension. **Refuse any tx where W pays, signs, funds, refunds or bundles with A.** | Fee/rent payer, co-bundling, extension leaks | S |
| M2 | **Alias gas via the rail.** First withdrawal is a small SOL withdrawal from Privacy Cash to A (covers fees, ATA and venue rent; on a 0.05 SOL withdrawal the 0.006 SOL + 0.35% fee is about 12%). The rail relayer pays withdrawal ATAs. Every account close refunds to A. | Hard fee/rent links | S |
| M3 | **Relayed withdrawals only.** Never self-submit. **Never default the recipient** (the SDK defaults to self). | Gas-payer and destination links | S |
| M4 | **Amount hygiene.** Deposit presets in round amounts (10/50/100 SOL, 100/500/1k USDC). Alias funding = randomized split into 2–3 withdrawals that **differ from the deposit**. No "max" button. Exit = round amounts, never the cumulative balance. | Unique amounts, knapsack, send-max | M |
| M5 | **Timing.** Default minimum wait with a visible countdown plus random jitter. "Demo mode" can skip it but the score visibly drops. Proofs bind to recent Merkle roots, so the user must return to withdraw (no pre-signing). | FIFO and timing heuristics | S |
| M6 | **Exit destination checks.** Red-block if the destination equals W, any address connected this session, or any address that funded W (1 hop via RPC). | Withdraw-to-known-address | S |
| M7 | **Network separation.** Separate RPC endpoint or key for A traffic. Talk to venues via APIs/SDKs, never their frontends. **Zero third-party scripts.** No backend sees W; its sanctions check runs in the browser. Recommend VPN/Tor with the geo-block caveat. | RPC, frontend and our-own-backend linking | M |
| M8 | **Uniform tx fingerprint.** One app-wide CU price/limit policy and one Jito tip policy for all users. No referrers or memos tied to the user. No ALTs or nonces owned by W. | Tx-construction fingerprinting | S |
| M9 | **Rail honesty in the picker.** Privacy Cash and Umbra = "unlinkable". Helius Default Ring and Confidential Balances = "hides amount only". Show TVL and the 24 h deposit count per rail and token. | Users picking a non-anonymizing rail | S |
| M10 | **Compliance gate.** OFAC address check of W in the browser before deposit; geo-block (US, KR, OFAC, plus venue lists); ToS anti-MNPI; private mode off for KYC'd venues. | Legal and judging narrative | S |
| M11 | **Privacy score panel** (§7.3) on every action. | Makes the limits visible and is the demo hook | M |

### 7.2 Nice-to-have

| # | Idea | Why |
|---|---|---|
| N1 | **Mirror-trade detector.** Read W's public Jupiter Perps/Drift positions and warn if A opens the same market and direction within N hours. Add size and time jitter suggestions. | Cross-venue correlation; cheap and demoable |
| N2 | **Asset hop inside the rail** (Privacy Cash private swap SOL→USDC before funding A) | Breaks same-asset matching (90.6% of STRK20 certain links were same-asset) |
| N3 | **Alias rotation and burn.** "Close alias": close accounts → refund to A → re-shield all → new alias index. | Limits behavioural fingerprint accumulation and blast radius |
| N4 | **Selective-disclosure export** (signed W→A linkage bundle, CSV of the alias's trades) | Compliance story; tax |
| N5 | **Insider-risk market filter** (disable private mode for mention or military markets) | CFTC narrative |
| N6 | Client-side Merkle proofs / full-tree sync for Privacy Cash, if the SDK permits (UNVERIFIED) | Removes the indexer's "which note" knowledge |
| N7 | Nym/Tor transport for A's RPC (e.g. solmix) | Hides IP from RPC and relayer |
| N8 | Umbra as a second rail; viewing-key UX | Choice of rail, auditability |
| N9 | **Roadmap only:** pooled venue account (program-owned venue account with an internal ledger) | Removes per-alias venue accounts entirely |

### 7.3 "Privacy score" design (client-side, per action)

Show **two axes**, because an operator-side leak doesn't show up on-chain:

**Axis 1: vs the public chain (in bits / crowd size).** For a planned withdrawal of amount `w` (token `t`) at time `now`:

```
candidates = deposits into pool(t) with amount >= w (fee-adjusted)
             in [now - 30d, now - 10min], excluding deposits by addresses
             that have since received a withdrawal of ≈ their deposit   (lower bound, PP-style)
bits = log2(|candidates|)
penalties (subtract, floor at 0):
  - Δt since user's own deposit < 1h: -4 bits; < 24h: -2 bits          (timing; PP/Railgun findings)
  - w within ±(0.35% + 0.006 SOL) of any own deposit, or not a round number: set bits = 0  (amount fingerprint)
  - same token as deposited and no in-pool swap: -1 bit                (asset match)
  - destination = W / session address / W's funder: bits = 0 (RED)
  - fee payer not a relayer: bits = 0 (RED)
  - alias SOL funded from outside the rail: bits = 0 (RED)
  - alias age > 30d or > 100 trades: -1 bit (behavioural accumulation)
display: "You blend in with ~2^bits deposits"  green ≥ 7 bits (~128), yellow 4–7, red < 4
```

The data comes from public pool events, which we read client-side from RPC or Dune. Privacy Cash deposit amounts are public in the deposit transactions.

**Axis 2: vs operators (checklist, no number).**
- Relayer and indexer can see your IP: yes / VPN-on (self-attested).
- Proof generated locally: yes / no (Helius).
- Venue requires KYC: yes / no.
- RPC context separated: yes / no.
- Our app logs: none (statement).

**Per-action labels:**
- *Deposit*: "Public: anyone sees W deposited 10 SOL into Privacy Cash, and analytics firms label this as mixer exposure."
- *Fund alias*: Axis 1 score.
- *Trade*: "Position public on the alias; mirror-trade check: OK/WARN."
- *Exit*: Axis 1 score plus a destination check.

### 7.4 Honest limits to state in the pitch

1. **We hide *who*, not *what*.** Alias positions, sizes, P&L and liquidation prices are public on Solana venues.
2. **The deposit is public and labelled.** Your main wallet will show privacy-pool exposure to analytics firms and some CEXs.
3. **The crowd is small.** Solana privacy pools hold low single-digit millions (Privacy Cash about $1.6M TVL on 2026-12-03). Large sizes can't hide by amount; you need time and splitting, and even then the score may stay yellow or red.
4. **Operators can see metadata.** Rail relayers, indexers and screeners (and Helius when proving server-side), RPCs and venues see IPs and sometimes the note being spent. We rely on their no-log policies; logs are subpoenable.
5. **One mistake is retroactive.** A single link exposes the alias's *entire* history. Aliases should be rotated.
6. **KYC venues aren't anonymous.** DFlow/Kalshi Proof binds identity to the wallet.
7. **Not a tool to evade the law.** The app checks the wallet against OFAC's listed Solana addresses (4 as of 2026-11-20, exact match, no exposure analysis; a modified client skips it) and our servers geo-block; Privacy Cash's relayer screens deposits on its side. Trading on material non-public information stays illegal (CFTC Rule 180.1) and venues surveil for it. Users can produce a disclosure bundle.
8. **Hackathon build.** Unaudited app code; demo-mode timing shortcuts give weak privacy, and the score shows it. Out of scope: global network adversaries and compromised devices.
9. **Rail risk.** Rails can pause deposits (Privacy Cash, 2026-11-04) and have upgradeable programs (multisig). Withdrawals stayed open in that incident.

---

## 8. Open questions (to verify before or while building)

1. **Privacy Cash SDK:**
   - Can a client get Merkle paths without telling the indexer which leaf (full-tree download)? (UNVERIFIED)
   - Does the relayer create the destination ATA for SPL withdrawals and include it in the 0.006 SOL fee? (Implied by the audit's won't-fix finding; UNVERIFIED.)
   - What is the min withdrawal? The SDK errors "withdraw amount too low" (VERIFIED), but no number is given.
2. Are **Helius anonymous Custom Rings** live on mainnet yet? (Oct 2026 doc said "in audit, Q4 2026"; UNVERIFIED as of today.)
3. **Umbra SDK:** can we withdraw to a fresh alias with a relayer-created ATA from browser JS, and what are the current relayer tips? (Mechanism VERIFIED; numbers UNVERIFIED.)
4. **Drift venue status** after the 2026-04 $285M exploit. The docs.drift.trade FAQ fetched today describes "Velocity", which suggests a rebrand. (UNVERIFIED; another research file should confirm venue choice.)
5. Does **Jupiter Perps / Predict** expose any per-wallet social or profile data beyond the documented `pnl-history`? Does its API require a key tied to us, and does it log the client IP?
6. Live per-token pool stats for the score: is there a public indexer endpoint, or do we parse program logs ourselves via Dune / `getSignaturesForAddress`?
7. Range API terms and rate limits for a hackathon key. Answered 2026-12-05: the API is institution-only, so we check OFAC's sanctioned Solana addresses in the browser instead (no key, no backend).

---

## 9. Key sources (all accessed 2026-12-03)

- Railgun: https://emergentmind.com/papers/2606.25926.md ; https://arxiv.org/abs/2608.22987
- Privacy Pools: https://ethprivacy.tools/how-private-is-privacy-pools ; https://l2beat.com/privacy/projects/privacy-pools
- STRK20: https://ethprivacy.tools/how-private-is-strk20
- Tornado: https://arxiv.org/abs/2201.09035 ; https://arxiv.org/abs/2005.14051 ; https://arxiv.org/abs/2510.09433 (withdrawn)
- Web3 leaks: https://www.usenix.org/conference/usenixsecurity23/presentation/torres
- Privacy Cash: https://privacycash.mintlify.app ; https://privacycash.mintlify.app/sdk/withdraw ; https://privacycash.mintlify.app/documentation/user-docs/privacy-tips ; https://prifi.info/protocols/privacy-cash ; https://solanacompass.com/news/privacy-cash-pauses-deposits-after-elliptic-traces-12m-in-binance-hack-funds-to-its-pools
- Umbra: https://docs.umbraprivacy.com/privacy/visibility ; /privacy/leaks ; /privacy/anonymity-set ; /privacy/practices ; /privacy/metadata ; /docs/fees/relayers ; https://sdk.umbraprivacy.com/explainers/visibility
- Helius: https://helius.dev/docs/privacy/concepts/overview ; https://helius.dev/docs/privacy/concepts/encryption ; https://solana.com/docs/finance/privacy
- Range: https://docs.range.org/risk-api/risk-introduction ; https://docs.range.org/risk-api/guides/onchain-risk-verifier
- Elliptic: https://elliptic.co/insights/ai-agents-can-now-use-a-crypto-mixer
- Venues: https://developers.jup.ag/docs/prediction ; https://quicknode.com/guides/solana-development/3rd-party-integrations/kalshi-prediction-markets-with-dflow ; https://degenbench.com/en/prediction-markets/jupiter-predict
- Legal: https://www.cftc.gov/PressRoom/PressReleases/9185-26 ; https://cftc.gov/PressRoom/PressReleases/9289-26 ; https://gtlaw.com/en/insights/2026/4/prediction-markets-a-cftc-enforcement-update ; https://cnbc.com/2026/05/22/kalshi-polymarket-comer-insider-trading-probe-congress.html ; https://mayerbrown.com/en/insights/publications/2025/08/the-tornado-cash-trials-mixed-verdict-implications-for-developer-liability ; https://www.theblock.co/news/regulation/2026-08-26-tornado-cash-roman-storm-retrial-april-2027-412761 ; https://www.moneylaunderingnews.com/2026/11/fincen-withdraws-proposed-unhosted-wallet-and-cvc-mixing-rules/
- Solana infra: https://solana.com/docs/tools/kora/getting-started ; https://docs.jito.wtf/lowlatencytxnsend/
