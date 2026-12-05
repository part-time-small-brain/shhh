# 01 — Privacy rails on Solana (for private perps / prediction-market trading)

Research date: **2026-12-03**. Goal: catalogue every privacy protocol that can move USDC/SOL from a user's main wallet to a fresh, browser-derived alias wallet **without an on-chain link**, and back again. Then pick 3–4 that can be pluggable adapters in a 5-day hackathon build.

**Legend.** **[V]** = verified against a primary source (link given), an npm registry entry, or a mainnet RPC read I made myself. **[U]** = unverified (secondary source, search snippet, or my inference). Doc dates are given where the page shows one.

---

## 0. TL;DR

* **Usable rails today (mainnet, withdraw to any address, relayer pays gas, TS SDK):** **Privacy Cash**, **Cloak**, **Umbra/Nimbus V2**. Smaller ones that work the same way: Veil, Mixoor, Hinkal, Turbine Cash, Encifher, ShadowWire (external transfers).
* **Helius Solana Privacy Rings is NOT an unlinkability rail today.** Rings went live on mainnet on 2026-11-10. The permissionless **Default Ring** is *confidential* only: asset and amount are hidden, **sender and recipient are public**. *Anonymous* rings, which hide sender and recipient and are relayer-submitted, exist only as **Custom Rings**. Those are enterprise-only, still in audit, and targeted for Q4 2026. They are not on mainnet. The "contradiction" in older material comes from mixing the two ring types, plus a stale llms.txt (dated 2026-09-23) that still says "devnet only".
* **Token-2022 Confidential Balances**: amount-only privacy, sender and recipient public, and USDC/USDT mints do not support it. Not a rail.
* **Off-chain/trusted routers** (Houdini Private Send, SilentSwap, Aurora Confidential Intents, MagicBlock private payments) can fund an alias. They rely on a CEX, operator, enclave or NEAR private shard instead of a ZK pool, and take minutes (Houdini: 5–50 min).
* **Anonymity set (my mainnet RPC sample, 2026-12-03):** Privacy Cash ≈ **590 tx/day**, TVL ≈ **$1.5M** (9,450 SOL + 860k USDC). Umbra V2 ≈ 76 tx/day, ~$150–230k. Cloak ≈ 29 tx/day. Rings ≈ 2,000 tx/day, but that does not matter because Rings is not anonymous.
* **Recommended adapters:** 1) Privacy Cash, 2) Cloak, 3) Umbra/Nimbus (blocked on getting a gateway token by email), 4) Houdini Private Send via x402 as the "different trust model / cross-chain" option. None of the ZK pools has a devnet, so **all testing costs real mainnet money** (small amounts).

---

## 1. Master comparison table

Columns: **Hides** = S(ender) / R(ecipient) / A(mount) / T(oken) as seen by a chain observer for a full main→alias move. **Unlinkable to fresh addr** = can withdraw to an arbitrary new address with no on-chain link. **Recipient needs SOL?** = does the alias need SOL to receive.

| Rail | Status | Hides (main→alias) | Unlinkable to fresh addr | Gas for withdraw | Recipient needs SOL? | TS SDK (npm) | Tokens | Withdraw fee | Min | Anon-set signal | Trust model |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Privacy Cash** | Mainnet (no devnet) | link S↔R; A and T visible at the edges | **Y** | Relayer | No | `privacycash` 1.3.3 | SOL, USDC, USDT, ZEC, ORE, STORE, jlUSDC, jlWSOL | 0.35% + 0.006 SOL (≈0.397 USDC for SPL) | 0.01 SOL / 2 USDC | TVL ~$1.5M; ~590 tx/day; 916k leaves | ZK (Groth16) + relayer screening |
| **Cloak** | Mainnet beta (no devnet), live since 2026-08-24 | link S↔R | **Y** | Cloak relay | No | `@cloak.dev/sdk` 0.2.21 | SOL, USDC, USDT, BRS | 0.3% + 0.005 SOL / 0.45 USDC | deposit 0.01 SOL / 1 USDC | ~29 tx/day | ZK (Groth16) + screening |
| **Umbra / Nimbus V2** | Mainnet (devnet IDs published) | link S↔R; in-pool sends hide S, R, A, T | **Y** | Relayer (sponsored, tip 0 now) | No (needs ≥890,880 lamports if receiving native SOL) | `@umbra-privacy/nimbus-solana-web` 0.1.x (browser only) | 57 mints incl. USDC, SOL | gov-set bps (cap 5%); reported 0.1% withdraw [U] | — | TVL ~$150–230k; ~76 tx/day | ZK + 6 attesters (3 Nitro TEE guardians, screener, fee enclave, data endorser) |
| Umbra V1 (Arcium MPC, legacy) | Mainnet, legacy | link S↔R | Y | Relayer | No | `@umbra-privacy/sdk` 4.0.0 | 18 pools | — | — | ~$85k, 76 depositors/30d | MPC (Arcium) |
| **Helius Privacy Rings – Default Ring** | Mainnet since 2026-11-10 (beta) | **A, T only** (S, R public) | **N** | Sender signs (gas sponsor optional) | n/a | `@heliuslabs/spr` 0.9.0-alpha | SOL, any SPL / Token-2022 | 5,000 lamports forester fee per tree | — | ~2,000 tx/day | ZK, Helius GPU prover (TEE) |
| Rings – Custom *anonymous* Ring | In audit, target Q4 2026, enterprise | S, R, A, T | Y (in principle) | Relayer | — | same | — | — | — | — | ZK + ring policy/auditor |
| Token-2022 Confidential Balances | Mainnet | A only | N | Sender | — | `@solana/spl-token` (+ ZK ElGamal proofs) | Only mints created with the extension (no USDC/USDT) | — | — | — | ZK ElGamal |
| **Veil** | Mainnet | link S↔R | Y (also "fresh one-time address") | Relayer | No | ? (no npm found) [U] | SOL, USDC, USDT, any SPL / Token-2022 | 0.3% shield + 0.3% withdraw | none (limits lifted) | TVL ~$856 | ZK Groth16 |
| **Mixoor** | Mainnet | link S↔R | Y | User submits on Solana [V per Mixoor FAQ] | **Yes** (no relayer on Solana) | ? | SOL, USDC | 0.15% | 0.05 SOL / 10 USDC | TVL ~$49 | ZK + Range screening |
| **Hinkal** | Mainnet (multichain) | link S↔R | Y | Whitelisted relayer | No | `@hinkal/common` 0.4.1 | SPL | ? | ? | Solana TVL ~$4k | ZK + optional TEE sign-in |
| Turbine Cash | Mainnet [U] | link S↔R [U] | Y [U] | ? | ? | ? | ? | withdraw fee [U] | ? | ? | ZK [U] |
| **Encifher (encrypt.trade)** | Mainnet | S, R, A (TEE) | Y (relayer pays out plaintext) | Relayer | No | `encifher-swap-sdk` 1.1.0 (SDK key needed) | Blue chips, USDC | ? | ? | ? | TEE coprocessor + threshold ElGamal |
| **ShadowWire (Radr)** | Mainnet [U] | external transfer: S hidden, A visible | Y (external) [U] | API | ? | `@radr/shadowwire` 1.1.15 | 22 tokens | SOL 0.5%, USDC 1% | per-token `getMinimumAmount` | ? | Bulletproofs + Radr API |
| **MagicBlock private payments** | Mainnet (`mainnet-private`) | R obscured by delayed/split queue; **A visible** | Partial (timing/amount linkable) | Sender, or gasless sponsor | No | REST `payments.magicblock.app` (+ `@magicblock-labs/ephemeral-rollups-sdk`) | Any SPL; gasless only USDC/USDT | 0.1% + 4,539,280 lamports per transfer (API reports 2,039,280) (+0.2 USDC if gasless) | 0.5 USDC (gasless) | ? | Intel TDX TEE rollup |
| **Houdini Private Send** | Mainnet (CEX-routed) | S↔R link broken by 2 CEX hops | Y | n/a (CEX payout) | No | REST `api-partner.houdiniswap.com` (API key or **x402**) | SOL, USDC (tokens with `hasSelfPrivate`) [U] | ~2× standard spread, all-in quote | per-quote min/max | volume n/a | Trust in 2 CEXs + Houdini (sees IP; compliance headers) |
| **SilentSwap** | Mainnet | S↔R | Y (Solana out via `dest`, operator-enabled) [U] | n/a | No | `@silentswap/sdk` 2.3.0 | USDC (+ any via `dest`) | 1% total | 10 USDC | n/a | Trust in SilentSwap backend |
| **Aurora Confidential Intents** | Mainnet | origin wallet and route hidden; destination public | Y | n/a | No | REST `intents-api.aurora.dev` (`confidentiality:"advanced"`) | 1Click/NEAR Intents assets | quote-based | ? | n/a | Trust in NEAR "private shard" |
| Arcium (MXE, C-SPL) | Mainnet Alpha (Feb 2026); C-SPL mainnet "planned" | — | — (infra, not a rail) | — | — | `@arcium-hq/client` 0.16.0 | — | — | — | — | MPC |
| Inco Lightning | **Solana devnet beta only** | — | — | — | — | `@inco/solana-sdk` 0.0.2 | — | — | — | — | TEE/FHE-style handles |
| Light Protocol / ZK compression | Mainnet | nothing (public state) | N | — | — | `@lightprotocol/stateless.js` | — | — | — | — | Team joined Helius (Rings) |
| Solana Private Channels | **Devnet** | hidden from outsiders, visible to operator | ? | — | — | — | allowed SPL | — | — | — | Operator state channel |
| Hush (hush.so) | Mainnet wallet ext. | uses Privacy Cash | Y via wallet | — | — | none (Chrome extension) | SOL | PC fees | — | — | — |
| GhostWare / GhostPay | Mainnet [U] | claims stealth links | ? | ? | ? | none found | ? | ? | ? | ? | Unclear ("ShadowNet relays") |
| Noctura | **Presale / not live** | — | — | — | — | none | — | — | — | — | — |
| Elusiv | **Dead** (sunset 2024-02-29, withdraw-only until Jan 2025, became Arcium) | — | — | — | — | — | — | — | — | — | — |

Sources for each row are in the per-rail sections below.

---

## 2. The rails, one by one

### 2.1 Privacy Cash ⭐ (largest anonymity set)

* **Status:** Mainnet. Program `9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD` (upgrade authority moved to multisig `AWexibGxNFKTa1b5R5MN4PJr9HWnWRwf8EW9g8cLx3dM` per README) [V: [repo](https://github.com/Privacy-Cash/privacy-cash), SDK `src/utils/constants.ts`]. **No devnet**: the FAQ says "Not for now. Please test on mainnet." [V: [FAQ](https://privacycash.mintlify.app/documentation/sdk-reference/faq), doc dated 2026-06-11].
* **Model:** Tornado-style UTXO pool with arbitrary amounts (2-in/2-out), Groth16/Circom, Merkle depth 26 [V: SDK constants]. Withdrawals to any recipient. The withdrawal is submitted by the relayer `api3.privacycash.org`, and **deposits are also POSTed to the relayer's `/deposit` path** after the user signs [V: `src/deposit.ts`].
* **What it hides:** the deposit→withdraw link. Deposit shows main wallet + token + amount; withdrawal shows recipient + token + amount [V by design; README "withdrawals cannot be linked to deposits"].
* **Fees and limits (live `GET https://api3.privacycash.org/config`, read 2026-12-03)** [V]:
  * `deposit_fee_rate: 0`, `withdraw_fee_rate: 0.0035` (0.35%), `withdraw_rent_fee: 0.006` SOL; for USDC `usdc_withdraw_rent_fee ≈ 0.397` USDC.
  * `minimum_withdrawal`: SOL 0.01, USDC 2, USDT 2.
  * On-chain max deposit per tx: **10,000 SOL** (read from tree PDA `6VVKJ44WTJGCksTGJHjf1kJWZaMf9Nswgj6w7Dtrw55D`, offset 4120) [V: my RPC read].
* **Who pays:** user pays network fee on deposit; relayers pay on withdrawal; integrators **cannot sponsor gas**; integrators may add a fee-transfer ix on deposit [V: FAQ].
* **SDK:** `privacycash` (npm 1.3.3, 2026-11-05, "audited by Zigtur") [V: [npm](https://www.npmjs.com/package/privacycash)].
  * Node class: `new PrivacyCash({ RPC_url, owner: Keypair })` → `deposit({lamports})`, `withdraw({lamports, recipientAddress, referralId?})`, `getPrivateBalance()`, `depositUSDC/withdrawUSDC`, `depositSPL/withdrawSPL({base_units, mintAddress, recipientAddress})`, `getPrivateBalanceSpl(mint)` [V: `src/index.ts`].
  * Browser: `import { withdraw, withdrawSPL, ... } from "privacycash/utils"` with `EncryptionService.deriveEncryptionKeyFromSignature(sig)` over the message `"Privacy Money account sign in"`, `keyBasePath: '/circuit2'` (serve zkeys yourself), `storage: localStorage`, `lightWasm` from `@lightprotocol/hasher.rs` [V: [frontend docs](https://privacycash.mintlify.app/sdk/frontend), [withdraw-fe](https://privacycash.mintlify.app/sdk/withdraw-fe)]. Demo app: `Privacy-Cash/solana-sdk-demo-interface`.
  * Proving: **client-side snarkjs `groth16.fullProve`** [V: `src/utils/prover.ts`]. Proof time not documented [U].
  * Requires **Node 24+**. Next.js needs a postinstall that copies hasher wasm [V: npm README].
* **Compliance:** relayer-side screening exists. The SDK special-cases relayer errors containing `risk` / `Service rejected` [V: npm README]. Marketing mentions selective disclosure / OFAC-aware [U].
* **Audits:** Accretion, HashCloak, Zigtur, Kriko; verified build hash `4f0a26e6…` [V: README]; "14 audits" [U: Trojan blog].
* **Anonymity set:** DefiLlama Solana TVL **$1.52M** = 9,450 SOL + 859,965 USDC + 13,525 USDT (2026-12-03) [V: `api.llama.fi/protocol/privacy-cash`]. SOL vault PDA (`tree_token`) holds 9,443.9 SOL [V: my RPC read]. Tree `nextIndex` = **916,016** commitments [V]. Last 1,000 program txs spanned 40.6 h, so **~590 tx/day** [V: my RPC sample]. "$160M+ volume" [U: SIP blog Jan 2026]; "$400M+" [U: devrels.xyz].
* **CPI/programmability:** none for our purpose. Pool-internal swaps exist in the app, not in the SDK [U].
* **Latency:** deposit = 1 tx + indexer wait (`waitForIndexedOutput`); withdraw = proof + relayer submit, i.e. seconds [V mechanics / U timing].
* **Gotchas:**
  * Keys are derived from a wallet signature. Non-deterministic signers (some hardware/MPC wallets) can **lose funds forever** [V: README warning].
  * SDK says "NOT supposed to support hardware wallet" [V].
  * No devnet: our e2e tests spend real money (≥2 USDC or 0.01 SOL per withdrawal, plus fixed fee ~$0.4).
  * The relayer can refuse (screening), and the deposit also goes through it.
  * Fixed fee 0.006 SOL makes small SOL top-ups expensive.
* **Also:** Umbra's consumer app and Hush route private sends through Privacy Cash [V: [umbraprivacy.com](https://www.umbraprivacy.com/), [hush.so/docs](https://hush.so/docs)]. Not to be confused with `privacycash.fun`, an unrelated Rings-based launchpad [V].

### 2.2 Cloak ⭐ (cleanest SDK)

* **Status:** Mainnet beta only ("no devnet or testnet deployment, and the SDK refuses to run against a local validator"). Shield Pool program `zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW`, upgrade authority Squads 2-of-3 + 1h timelock, live since **2026-08-24** [V: [program-ids](https://docs.cloak.ag/resources/program-ids), [networks](https://docs.cloak.ag/get-started/networks-and-assets)].
* **Model:** per-mint UTXO shielded pools, single `Transact` instruction (public amount >0 deposit, =0 private send, <0 withdraw), Groth16 proofs generated in browser workers in "under three seconds" [V: [docs](https://docs.cloak.ag), [overview](https://docs.cloak.ag/platform/overview)].
* **Hides:** link between deposit and withdrawal. Private sends hide sender, recipient and amount. Edges are public [V: [privacy-guarantees](https://docs.cloak.ag/concepts/privacy-guarantees)].
* **Fees (on-chain `PoolConfig`, read by Cloak 2026-11-30)** [V: [fees](https://docs.cloak.ag/concepts/fees)]:
  * Deposit and private send: free.
  * Withdraw: SOL `5_000_000 lamports + 0.3%`; USDC/USDT `0.45 + 0.3%`.
  * Min deposit: 0.01 SOL / 1 USDC.
* **Who pays:** withdrawals and sends are submitted by Cloak's relay (`https://api.cloak.ag`). The user signs nothing and needs no SOL. The depositor pays deposit gas [V: [withdraw guide](https://docs.cloak.ag/guides/withdraw)].
* **SDK:** `@cloak.dev/sdk` 0.2.21 (2026-12-02) [V: npm].
  * High level: `createCloak({ wallet, rpc })` → `cloak.shield({from:"solana", token:"USDC", amount:"5"})`, `cloak.withdraw({to, token, amount, ref?, onProgress})` (fee added on top so exactly `amount` arrives), `cloak.quote(...)`, `cloak.balance()`, `cloak.send({to:"cloak_…"})`.
  * Receipts carry `status, amount, fee, txs`; `CloakCallError` has `.code` and `.retryable`; idempotency via `ref` [V: [quickstart](https://docs.cloak.ag/get-started/quickstart)].
  * Works with Wallet Standard, Phantom, wallet-adapter, Privy, custom signers (`signerFromSecretKey`), Node 22+.
* **Cross-chain:** shield from Base/Polygon/Sui USDC (and Base ETH) directly into a private balance; send out to Base/Polygon/Sui/Tron [V: networks page].
* **Compliance:** deposits carry a signed risk assessment that the program checks via instruction introspection (index 0); withdrawals are screened before authorization; viewing keys for disclosure [V: [custom-programs](https://docs.cloak.ag/sdk/custom-programs), privacy-guarantees].
* **CPI:** **explicitly forbidden** (`CpiNotAllowed` 0x10D8) [V].
* **Audits:** "built from independently audited code plus subsequent fixes" (auditor not named in the fetched page) [U].
* **Anonymity set:** last 1,000 txs spanned 829 h, so **~29 tx/day** [V: my RPC sample]. Small. Not on DefiLlama.
* **Gotchas:** mainnet only; small anonymity set; first proof downloads the circuit bundle from GCS; on first use a wallet must sign twice (determinism check).
* **Integration notes (2026-12-05, `@cloak.dev/sdk` 0.2.23, `packages/rails/src/cloak.ts`)** [V: SDK source, mainnet reads]:
  * USDC pool `CtnHAR6…`, vault `9rgTvN6BYFcaYLKYA2XqKuTiKQ24wgenLg6HWdF4kuA1` (owner = vault authority PDA `HS4QMJB…`), held 1,411 USDC. Fee from `PoolConfig`: 0.45 USDC + 0.3%. Relay `/health` lists ALT `329p1x7…` and supplemental ALT `DJMC2S5…` (the relay extends it with each SPL depositor's ATA and nullifier PDAs).
  * Relay origin, RPC (no localhost) and circuit host (`storage.googleapis.com/cloak-circuits/circuits/0.2.0`, digests pinned) are fixed in the build; a browser can't serve the circuits from our origin.
  * Withdrawals and sends carry a relay request signed by the wallet (`CLOAK_RELAY_REQUEST_AUTH_V1\n/transact\n<program>\n<uuid>\n<unix s>\n<sha256 hex>`, valid 300 s); viewing-key registration signs `CLOAK_VIEWING_KEY_REGISTER\n<wallet>\n<uuid>\n<nk hex>`. The withdrawal risk quote asks the relay with `wallet` and `recipient`, so Cloak (and its screening provider) sees both.
  * Deposits: the wallet signs and sends itself; the SDK re-signs on blockhash expiry or transport errors and falls back to a depositor-signed throwaway ALT if the relay's fails. The depositor pays rent for the risk-nonce PDA (890,880 lamports) and two nullifier PDAs (897,840 each).
  * 11 of 11 sampled USDC withdrawals paid recipients whose token account already existed and none included the ATA program: the relay most likely doesn't create the recipient's USDC account.
  * Every withdrawal tx has an Ed25519 instruction verifying a relay quote (42-byte message: tag 1, u64 slot, 32 bytes, 1 byte). The 32 bytes are not any account of the tx, nor raw/SHA-256/BLAKE3 of the depositor or recipient in one sample: unexplained, checked again in R5.

### 2.3 Umbra → "Nimbus" V2 ⭐ (strongest in-pool privacy, most friction)

* **Naming:** Umbra's protocol/SDK is now branded **Nimbus** (`docs.nimbusprivacy.xyz`, `sdk.nimbusprivacy.xyz`; old `*.umbraprivacy.com` URLs serve the same docs) [V]. The consumer app is still "Umbra".
* **Status:** Mainnet. Shielded pool `nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK`, user registry `user69YjhU8d8noiQy9H3zsPnSiT38DK8qZfmrWSLjL`, plus fee-enclave, guardian registry, nitro verifier, p384 verifier, screener, zone programs. Devnet IDs are also published (pool `7GvmVVaJis46CDFPdcjpYqEzQtLcPaHTQD7cFrikgkAi`) [V: [addresses](https://docs.nimbusprivacy.xyz/resources/addresses), 2026-10-13]. The SDK docs only describe mainnet ("every example … moves real funds") [V].
* **Note on Arcium:** V2 is **not Arcium/MPC**. It uses ZK notes plus **3 guardian nodes in AWS Nitro enclaves**, a screener (CipherOwl + OFAC list), a fee enclave and a data endorser; all 6 must co-sign [V: [what-is-nimbus](https://docs.nimbusprivacy.xyz/introduction/what-is-nimbus), [assumptions](https://docs.nimbusprivacy.xyz/security/assumptions)]. The older **V1** (`@umbra-privacy/sdk` 4.0.0, Arcium MPC) is labelled "legacy" on the stats site, holds $84.8k and has 76 depositors/30d [V: [stats](https://stats.umbraprivacy.com/v1)].
* **Hides:** registration publicly ties main wallet ↔ derived *platform wallet* ↔ identity commitment. Deposits show platform wallet, token and amount. **Withdrawals show destination, token and amount, but not who withdrew** (relayer submits). In-pool Private Send hides sender, recipient, amount and token [V: [visibility](https://docs.nimbusprivacy.xyz/privacy/visibility), 2026-10-15].
* **Withdraw to arbitrary address:** yes; `withdraw(ctx, {mint, amount, recipient})`. The relayer creates the recipient ATA and charges a creation fee. Native SOL via wSOL mint + `recipientTokenAccount = wallet`; the destination must end with ≥890,880 lamports [V: [withdraw](https://sdk.nimbusprivacy.xyz/withdraw)].
* **Fees:** protocol fee in bps per action/token set by governance (program cap 500 bps), relayer tip (currently 0 while the relayer "sponsors"), network fee [V: [fees](https://sdk.nimbusprivacy.xyz/explainers/fees), [fee-model](https://docs.nimbusprivacy.xyz/fees/fee-model)]. Current rates: "Private Withdrawals 0.1%, internal transfers 0.05%" [U: umbraprivacy.com banner seen only in a search snippet].
* **SDK:** `@umbra-privacy/nimbus-solana-web` (docs built against 0.1.1) [V]. Flow: `loadNimbusSdk({cluster:"mainnet"}, {assetsBaseUrl:"/nimbus/"})` → `openNimbusSession(sdk, {connectedWallet}, {gatewayToken})` → register → `createDepositContext`/deposit → `createWithdrawalContext(session)` + `withdraw(...)`. Results are discriminated unions (`relayed`, `refused`, `relay-refused`, `unsent`, `merge-failed`) with `settlement.kind` (`landed`/`pending`/…) [V].
* **Hard requirements (big hackathon risk)** [V: [setup](https://sdk.nimbusprivacy.xyz/getting-started/setup), [browser-support](https://sdk.nimbusprivacy.xyz/production/browser-support)]:
  1. **Mainnet gateway token**: email `dev@umbraprivacy.com`. Without it, registration and every payment fail `unauthorized`.
  2. **Browser only, desktop Chrome only tested.** Needs IndexedDB, Web Locks, module workers and WASM threads.
  3. **Cross-origin isolation** (`COOP: same-origin`, `COEP: require-corp`) on every page that loads it. This can break wallet popups, third-party iframes/images and perps-SDK assets on the same page. Plan a separate route or subdomain for the "rail" screen.
  4. Serve SDK assets yourself (`nimbus-solana-web copy-assets public/nimbus`). They are hash-pinned.
  5. Tab must stay open during proving. Phones are untested.
* **Compliance:** screener checks submitter, depositors and withdrawal recipients. Encrypted sender record + per-tx viewing key shared to guardians (selective disclosure). Zones. Escape hatch (48 h delay, discloses the note) [V: [screening](https://docs.nimbusprivacy.xyz/screening), FAQ].
* **Audits:** internal AI audits, Lean proofs, Kani; **external audits by Accretion and zkSecurity "this week"** (page dated 2026-10-26). There is no published external report yet [V: [audits](https://docs.nimbusprivacy.xyz/security/audits)].
* **Anonymity set:** DefiLlama V2 $149k (106k USDC, 378 SOL); Umbra stats V2 $232k (2026-12-03); ~76 tx/day [V: DefiLlama, stats site, my RPC sample]. The docs warn "the forester … is built but not deployed" [V: what-is-nimbus].
* **CPI:** not offered. Program-owned notes exist; Nimbus's relayer refuses them [V: relayers page].
* **Checked 2026-12-05 against `@umbra-privacy/nimbus-solana-web` 0.6.0 (adapter `packages/rails/src/nimbus.ts`)** [V: package source, mainnet reads]:
  * Cross-origin isolation is needed only for the default `threading: 'shared-memory'`; `threading: 'workers'` proves on shard workers on any page (loaded, pinned and started both worker scripts in Chrome with `crossOriginIsolated === false`).
  * The user registry binds a wallet to one platform wallet (PDA seeded by the owner only; a second identity fails `binding-mismatched`), so per-plan accounts are impossible. A custom `SignatureSecretStore` replaces the fixed "Umbra Privacy: Signature v0" unlock message, at the cost of not being the Umbra app's account.
  * Default v1 deposits are one atomic transaction (funding + deposit, fee payer the wallet); v0 splits into a funding transfer to the platform wallet and a platform-signed deposit. Mainnet pool transactions are v1.
  * Fee policy `4JXa6as…` (85 bytes): deposit 0, transfer 5, withdraw 10, pass-through 10 bps, deposit and transfer self-exempt. Pool USDC account `E3jzAVz…` (owner PDA `2sjnjAB…`) held 96,122 USDC.
  * Each withdrawal's spend-context request to `context.api-v2.umbraprivacy.com` carries the sender's identity commitment and the payout token account: Nimbus can link depositor and recipient.

### 2.4 Helius Solana Privacy Rings: resolving the contradiction

**Answer:** It depends on the ring type. Only one type is live.

| | Default (permissionless) Ring | Custom confidential Ring | Custom **anonymous** Ring |
|---|---|---|---|
| Live on mainnet? | **Yes**, since 2026-11-10 (beta) | No (audit, target Q4 2026) | No (audit, target Q4 2026) |
| Asset / amount | private | private | private |
| **Sender / recipient** | **public** | public | private |
| Who signs/submits | sender signs; gas sponsor optional | sender signs | **relayer** |
| Auditor | none | configurable | configurable |
| Access | anyone | enterprise (contact Helius) | enterprise |

Sources [V]: [overview](https://www.helius.dev/docs/privacy/concepts/overview) ("Sender – Public. The Default Ring is confidential."), [enterprise](https://www.helius.dev/docs/privacy/integration/enterprise) ("Custom Rings are currently being audited, with a target mainnet release in Q4 2026"), [solana.com/docs/finance/privacy](https://solana.com/docs/finance/privacy) ("Default Ring … on mainnet; Custom Rings in security audit"), [Solana Foundation launch post](https://solana.com/news/solana-privacy-rings-bring-programmable-privacy-onchain) (2026-11-10), [crypto.news](https://crypto.news/solana-privacy-rings-helius-mainnet-launch). The stale [llms.txt](https://helius.dev/docs/privacy/llms.txt) (last_updated 2026-09-23) still says "devnet only" and names the SDK `@heliuslabs/zolana`; the current SDK page says `@heliuslabs/spr`.

* **Deposit from a public balance** reveals sender, recipient, asset and amount. **Withdraw to public** reveals recipient, asset and amount, and the *sender* is public in a confidential ring [V: overview tables]. So **main → Rings → alias is fully linkable today.** Rings does not work as our rail.
* Private balances are bound to a Solana address via the **User Registry** (`regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ`): one Solana address maps to one Shielded Address. Transfers to unregistered recipients fail with `WALLET_RECIPIENT_NOT_REGISTERED` [V: [wallet integration](https://www.helius.dev/docs/privacy/integration/wallet)].
* **IDs** (same on mainnet and devnet) [V: [addresses](https://www.helius.dev/docs/privacy/addresses)]:
  * Solana Privacy Program `ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW`.
  * State tree `777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor`.
  * Interface PDAs: SOL `CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE`, USDC `H4RD4XSWp8TLmrNYCLmV74a5ixude5s9gGqpCFjXkBLQ`.
* **SDK:** `@heliuslabs/spr@^0.9.0-alpha` + `@solana/kit@^8.3`; `createSprClient({ solanaRpcUrl })`, `LocalKeys.fromKeypair`, `AssetRegistry`, `buildWithdrawalTransaction`, `getRegisterInstructionAsync`; Rust `spr-client` 0.10.0; CLI `zolana dev start` gives localnet [V: [sdk](https://www.helius.dev/docs/privacy/sdk), [endpoints](https://www.helius.dev/docs/privacy/endpoints)]. Devnet is available, which is unique among these rails.
* **Proving:** server-side Helius GPU prover behind a signed TEE policy, "tens of ms"; local proving via `helius-labs/privacy-ring-web-sdk` [V: overview, wallet integration].
* **Fees:** Solana fee + forester fee 5,000 lamports per state tree updated. CU limit ~450k in examples [V: architecture, withdraw guide].
* **Programmability (unique):** SPP can be **CPI'd**; "private escrows" in ZK Solana programs (swap, DvP, escrow examples in `helius-labs/zolana-examples`); CPI depth limit 5 [V: architecture]. This is the only rail where a program can act on a private balance directly.
* **Audits:** Certora, OtterSec, ZK Security; trusted-setup participants from SF, Blueshift, Zcash [V: SF launch post].
* **Activity:** ~2,031 tx/day [V: my RPC sample]. Integrations named: Decrypt, Ore, Aurora Intents; Backpack, DFlow, Jupiter, Squads, Titan "working on" [V: crypto.news].
* **Possible hackathon use (not as a rail):** keep the alias's idle USDC as a Rings confidential balance so its *size* is hidden, or plan a future "anonymous ring" adapter once Custom Rings ship.

### 2.5 Token-2022 Confidential Balances (native)

* Mainnet. Hides amounts and encrypted balances only. **Mint, token accounts, owners and the fact that A paid B are public**; deposits and withdrawals to/from the confidential balance carry cleartext amounts [V: [solana.com/docs/finance/privacy](https://solana.com/docs/finance/privacy), Oct 2026].
* **USDC and USDT are SPL Token mints, so not supported.** PYUSD and USDG have the extension with **manual approval** (issuer must approve your account) and no auditor key [V: same page].
* Depends on the ZK ElGamal Proof program. It was disabled for soundness fixes in 2025 and re-enabled; "only usable on mainnet since 17 June 2026" [U: elgamal.net; mixoor blog].
* **Verdict:** not a rail.

### 2.7 Arcium

* MPC network ("MXE"). Mainnet Alpha 2026-02-02, with Umbra V1 as first app [V/U: [rootdata](https://www.rootdata.com/projects/detail/arcium?k=NDcwOQ%3D%3D), ffnews]. **C-SPL (confidential SPL) on Solana mainnet is still listed under "Planned launches"** [V: [arcium.com/roadmap](https://arcium.com/roadmap)].
* SDK `@arcium-hq/client` 0.16.0 [V: npm].
* **Verdict:** infrastructure, not a rail. Useful only if we want encrypted order amounts.

### 2.8 Encifher / encrypt.trade

* TEE coprocessor + threshold ElGamal; on-chain handles. Users wrap tokens into "eTokens".
* **Private Send:** wrap → withdrawal event → **relayer sends plaintext tokens to the destination**, "no linkage between burn event emission and relayer transaction" [V: [private-send](https://docs.encifher.io/docs/private-send)].
* Wrap and swap are deliberately separate steps to avoid amount/time matching [V: [FAQ](https://docs.encifher.io/docs/faq)].
* Pre-swap compliance: wallet data is sent to third-party risk providers [V: [privacy policy](https://encrypt.trade/privacy)].
* **SDK:** `encifher-swap-sdk` 1.1.0 (2025-11-17): `new DefiClient({encifherKey, rpcUrl, mode:'Mainnet'})`, `getDepositTxn`, `getWithdrawTxn({..., receiver?})`, `getBalance`, `getAnonTransferMessageToSign` / `sendSignedAnonTransferParams` [V: [example repo](https://github.com/RizeLabs/encifher-swap-sdk-example) source]. **Needs an SDK key** (`SDK_KEY`), no README, last published a year ago.
* **Verdict:** viable but trust-heavy (TEE operator) and needs a key.

### 2.9 Light Protocol / ZK compression

* ZK compression is a **state-cost** technology; compressed accounts are public [V: [Trojan](https://trojan.com/blog/privacy-on-solana), Light docs]. Helius acquired Light on 2026-06-10, and that team built Rings [V: [The Block](https://theblock.co/news/deals/2026-06-10-solana-infrastructure-firm-helius-acquires-light-protocol-expand-onchain-privacy-403982)].
* Not a rail. Its building blocks (`@lightprotocol/hasher.rs`, groth16-solana) are used by Privacy Cash, Yona and others.

### 2.10 MagicBlock private payments (Ephemeral SPL Token API)

* **Mainnet.** REST API `https://payments.magicblock.app`, `cluster=mainnet-private` routes to a TEE (Intel TDX) Private Ephemeral Rollup.
* **Flow:** `POST /v1/spl/deposit` (`private:true`), `POST /v1/spl/transfer` (`visibility:"private"`, optional `minDelayMs/maxDelayMs`, `split` across queue entries, or to a **stealth handle** mapping to 1–10 keys), `POST /v1/spl/withdraw`. Auth is a wallet challenge/login bearer token [V: [private payments](https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments), 2026-11-19; [transfer ref](https://docs.magicblock.gg/pages/ephemeral-spl-token/api-reference/transfer)].
* **Privacy:** "reduces **linkability**, not total observability. **The amount is visible on the base layer**" [V].
* **Fees:** 0.1% privacy fee in-token + **2,039,280 lamports setup charge per transfer** (mainnet, per docs; mainnet charges 4,539,280, see below). Gasless mode adds a flat 0.2 USDC/USDT, min 0.5, USDC/USDT only [V].
* **Verdict:** usable "route" rail with a TEE trust model and amount-correlation weakness. Easy to integrate (REST, unsigned txs returned).
* **Tested 2026-12-05 (adapter `magicBlock`, check R6):**
  * `POST /v1/spl/transfer` builds an unsigned private base→base transfer with no key or login (CORS `*`): v0, one signer (the sender, also fee payer), only `SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2` instructions (plus an ATA create of the sender's own account with `initAtasIfMissing`), lookup table `54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB` (144 addresses, authority `3FwNxjb…`) [V].
  * The destination and its USDC account appear nowhere in the message bytes or the lookup table; the private-transfer instruction (discriminator 25: shuttle id u32, amount u64, exact_out, 80-byte encrypted destination, validator, encrypted suffix holding split and delays) encrypts the destination with fresh randomness each build (two builds for the same pair differ) [V]. The API (`api/` in `magicblock-labs/ephemeral-spl-token`, open source) sees from, to and amount in clear and does the encryption.
  * Simulated on mainnet from a funded wallet: the sender's USDC drops by amount + 0.1% (exact out) and its SOL by 4,539,280 lamports + fee, though the API's `fees.lamports` says 2,039,280 (the API source's constant is 4,539,280); a real sender paid the same on 2026-12-04 (`7tWw3hV…`) [V].
  * Limits from the API: `split` 1–15, `maxDelayMs` ≤ 2,678,400,000 (31 days), `split` ≤ amount [V]. The program splits `amount` into equal multiples of 5 tokens when it can (else 5-token prefix parts and a remainder, else `amount / split`), and draws each part's delay in [min, max] from a hash of the destination and queue position [V: `deposit_and_queue_transfer.rs`].
  * `clientRefId` is logged in clear by every payout (`client_ref_id: …`), so it must never be set [V: `execute_ready_queued_transfer.rs`, mainnet payouts `491ppzf…`, `5Prjtm7…`].
  * Mainnet history of the USDC vault `EgUQeWLDL8QyduApWvAPZcEitcNKQKdnNuvLm16Db8Dy` (owner PDA `5inNvZh…`, ~2,753 USDC, 40 transactions over 2.2 days, ~20 deposits a day): a sender's deposit names the sender; a validator clean-up seconds later (`MTEWGu…` or `MAS1Dt…`) names the sender, never the recipient; each payout (validator-signed, delegation program `DELeGG…` calling `SPLxh1…`) moves USDC from the vault to the recipient's USDC account, creating it with rent from the rent PDA `4RvdEG…`, and names the recipient, never the sender. Shared accounts only (vault, queue `DB8Cq…`, rent PDA) [V]. Payouts are version 1 transactions (web3.js 1.98 can't parse them).
  * Most users pick no delay: payouts land 2 s to 7 min after deposits, in equal parts that sum to the deposit minus 0.1% (e.g. 1,301,300 in, 4 × 325,000 out), so amount matching links them [V]. Compliance page: IP geofence at ingress and Range screening of "all relevant interaction points"; a screened transfer is "rejected or halted" [V: compliance framework]; what happens to the funds then is [U]. A queue-full or failed transfer is refunded to the sender by the program [V: source].
  * **Design in nameless:** funding (sender = main wallet) and exit (sender = alias, destination = a checked fresh wallet, arrivals read on the exit RPC); one arrival op per plan (Fast 2 parts 2–10 min, Balanced 3 parts 30 min–3 h, Max 5 parts 6–48 h), parts equal round multiples of 5 USDC; deposit = arrival + 0.1%, so core's score is 0 bits for every level (rule 5's round parts hold; the total can't differ from the deposit); arrivals settled by summing MagicBlock payouts to the destination's USDC account after the deposit's slot; payouts create a missing destination USDC account with rent from MagicBlock's rent PDA (e.g. `5Prjtm7…`, 2026-12-04) [V]. Sent on our owner RPC with our own blockhash, not via `/v1/transaction/send`; no `gasless` (the crank co-signs and takes 0.2 USDC) [U whether either matters].

### 2.11 Aurora Intents: Confidential Intents and delivery into Rings

* **Confidential Intents:** add `confidentiality:"advanced"` to the 1Click quote (`POST https://intents-api.aurora.dev/api/quote/${API_KEY}`), then send funds to `quote.depositAddress`. Routing happens inside a **"private shard of NEAR"**. **Hidden:** origin wallet, route, source↔destination link. **Public:** destination tx, asset, amount, recipient [V: [confidential-intents](https://docs.intents.aurora.dev/confidential-intents), [confidential-swaps](https://docs.intents.aurora.dev/intents-swap/confidential-swaps)]. API key from Widget Studio (signup) [V].
* **"Delivers into a confidential balance":** since 2026-11-10, Aurora can deposit swap output into the recipient's **Helius Privacy Rings (Default Ring)** balance, "same Solana address" [V: [@auroraisnear tweet](https://x.com/auroraisnear/status/2120162655491297647)]. Because Default Ring deposits show the recipient, this hides the *size* of what lands at the alias, not *who* received it.
* **Combined:** main (any chain) → Confidential Intents → alias Rings balance would hide the origin (trusting NEAR's shard), asset and amount. Whether `confidentiality:"advanced"` and Rings delivery can be combined in one quote is **[U]**.
* **Verdict:** usable "route" rail with a trust-based (operator shard) model, and a good cross-chain onboarding story.
* **Tested 2026-12-05 against `1click.chaindefuser.com/v0`, no key (check A7: not pursued):**
  * Without a key: `/v0/tokens` (Solana USDC = `nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near`, CORS `*`), `/v0/status`, and a public same-asset quote: 20 USDC → 19.846658, `withdrawFee` 0.153342, ETA 17 s [V].
  * Every confidential quote is 401 `User authentication is required for confidential intent quotes`: deposit into a confidential balance (`ORIGIN_CHAIN` → `CONFIDENTIAL_INTENTS`), withdrawal from it (`CONFIDENTIAL_INTENTS` → `DESTINATION_CHAIN`), and even a plain swap with `confidentiality:"advanced"` [V].
  * A User-Session needs no key: `raw_ed25519`, `signer_id` = hex of the ed25519 public key, sign the UTF-8 payload JSON, empty `intents`. `/v0/auth/authenticate` gave a 900 s JWT and `/v0/account/balances` answered with it (throwaway key holding nothing) [V].
  * The nonce salt is intents.near `current_salt` (`252812b3` on 2026-12-05) and it rotates: the documented `e110f317` fails `is_valid_salt`. Each auth needs a NEAR RPC view call first [V].
  * On `/v0/quote` a User-Session sent as `Authorization: Bearer` is parsed as a partner JWT (`Invalid token`); no other header carries it. Docs: partner key in `X-API-Key`, user session in `Authorization`. So confidential quotes need a partner key [V].
  * Aurora's proxy (`intents-api.aurora.dev/api/{route}/{apiKey}`) has quote, auth, balances and undocumented `generate-intent` / `submit-intent` routes (`raw_ed25519` accepted) and forwards a user session, but quotes refuse an unknown key (`Application key not found`) [V].
  * **Why neither key fits:** a NEAR partner-portal key is "backend only", so our server would proxy every call and see the plan account, the deposit address and the alias: the server would hold the wallet → alias link. An Aurora Studio key may ship in the browser, but it carries a referral "reflected in on-chain data and public analytics", which would tag every nameless deposit and shrink the crowd to nameless users (rules 6 and 10).
  * **Would change our mind:** a confidential quote route that takes only a user session, or an Aurora key whose referral is not published.

### 2.12 Houdini (Houdini Swap, owned by SOL Strategies)

* **Private route:** two independent CEX partners with an intermediary asset (optionally Monero). 5–50 min. Fees ~2× the standard route, all-in quote [V: [core concepts](https://docs.houdini.com/overview/getting-started/core-swap-concepts), [private swaps](https://docs.houdini.com/overview/swaps-and-transfers/private-swaps), [fees](https://docs.houdini.com/overview/coverage-and-economy/monetization-and-fees)].
* **Private Send** (same token in/out): `GET /v2/tokens?hasSelfPrivate=true` → `GET /v2/quotes/private-send?token&amount` → `POST /v2/exchanges/private-send {quoteId, addressTo}` → user pays `depositAddress` → poll order [V: [send](https://docs.houdini.com/developer-hub/swap-flows/send)].
* **Auth:** partner API key (email signup) **or x402 pay-per-request in USDC on Solana/Base with no registration** [V: [x402](https://docs.houdini.com/developer-hub/core-concepts/x402-pay-per-request)].
* **Privacy caveat:** quote requests require compliance headers `x-user-ip`, `x-user-agent`, `x-user-timezone` [V: [auth](https://docs.houdini.com/developer-hub/getting-started/authentication)]. Houdini and the CEXs see both ends; 72 h data retention per its privacy notice [V: llms.txt index].
* Chosen as Jupiter's private-swap router (Mar 2026) [U: Delphi snippet]; Jumper integration (Jun 2026) [V: [press](https://solstrategies.io/press-releases/sol-strategiess-houdini-swap-to-bring-private-cross-chain-transactions-to-jumper)].
* **Verdict:** "route" rail. No ZK; the trust sits with Houdini and the CEXs. Slow, but the deposit-address UX is simple, and it doubles as cross-chain onboarding.

### 2.13 SilentSwap

* V3 SDK `@silentswap/sdk` 2.3.0: `createSilentSwapClient({integratorId?})` → `client.quote({privacy:true, inputAddress, sourceAsset, sourceChainId, outputs:[{address, chainId, amount}]})` → `client.placeOrder(quote)` → track. "The backend observes the deposit, privately fulfills every recipient, obtains the notary signature" [V: [llms-full](https://docs.silentswap.com/llms-full.txt)].
* **Solana is a supported source** (`txKind:'svm'`, base64 `solanaTx`). **Direct USDC payouts land on Base or BNB only**; other destinations need `outputs[0].dest`, which is operator-enabled [V]. A Solana *destination* is **[U]**.
* **Fees:** 1% total (integrator share configurable). Min 10 USDC per output. Production browser origins must be registered [V].
* **Verdict:** poor fit for "fund a Solana alias" until Solana payouts are confirmed.

### 2.14 Yona

* UTXO pool (Groth16, Light ZK-compressed nullifiers), SOL + any SPL, private Jupiter swaps. Permissionless relayers take 0.3% on withdrawal [V: [fees](https://docs.yona.cash/concepts/fees), [relayer](https://docs.yona.cash/concepts/relayer), docs dated 2026-01].
* No public GitHub/npm found, not on DefiLlama, mainnet status unclear **[U]**. Skip.

### 2.15 Smaller live ZK pools (all same shape as Privacy Cash, tiny anonymity sets)

* **Veil:** mainnet; withdraw to any address "or to a fresh one-time address only your vault controls"; relayer submits; fee 0.3% on shield, withdraw and swap; ContractWolf audit; TVL ~$856 [V: [launch](https://app.veilit.xyz/launch), [compliance](https://app.veilit.xyz/compliance), DefiLlama]. No npm SDK found [U].
* **Mixoor:** SOL/USDC, 0.15% withdraw fee, min 0.05 SOL / 10 USDC. **On Solana the user submits the withdrawal themselves (no relayer)**, so the alias would need SOL, or the withdrawing signer becomes a link. Range screening; TVL ~$49 [V: [fees](https://mixoor.fun/fees), Range blog, DefiLlama].
* **Hinkal:** multichain shielded-UTXO SDK `@hinkal/common` (browser and Node; `prepareSolanaHinkal…`); Solana program with whitelisted relayers; Solana TVL ~$4k [V: [SDK](https://hinkal-team.gitbook.io/hinkal/hinkal-sdk/sdk-description), [program logic](https://hinkal-team.gitbook.io/hinkal/protocol/solana-program/program-logic), DefiLlama].
  * **Tested `@hinkal/common` 0.4.1 on 2026-12-05 (check A8: not pursued):**
    * The Vite build fails: the main class always loads `@defuse-protocol/intents-sdk` → Wormhole Algorand → missing `algosdk`. It adds ~2 MB gzip and pulls in Aptos, Cosmos, Stellar and Tron libraries.
    * The public `depositSolana` signs and sends by itself, retries up to 10 times with a new blockhash and a new wallet prompt each time, and reports to Hinkal's admin API. The unsigned-transaction path is private, so our guard can't check the deposit before the wallet signs it.
    * It ignores our RPCs: common reads go to a hard-coded `solana-rpc.publicnode.com` and Hinkal's `/server/solana` proxy, so one provider sees both sides (rule 7).
    * Circuit `.wasm` / `.zkey` come from `wallet-prodv12.hinkal.io/verifiers-v4/` with no hash check and are handed the spend key. The workers are SHA-384 pinned; the circuits are not.
    * Hinkal learns owner → recipient: notes are sealed to a hard-coded enclave key, withdrawals POST spent-note data and the recipient to `enclave-server.hinkal.io`, and `open` POSTs `{address: owner}` to `/monitor`.
    * Good: proofs run locally, withdrawals need no wallet signature (all levels possible), and the relayer creates the recipient's USDC account (e.g. tx `3MbtWP8kLW…`). USDC vault `BQ1S2Ra9rNJKsduZFfh8SGZv2oQhvfaUVLa9MWevZJHU` held ~1,014 USDC with 2-3 tx/day. The relayer (`EUTDvi…`) charges ~25 bps + 0.06-0.14 USDC flat.
    * **Would change our mind:** a Solana-only entry point, a public unsigned deposit transaction, an injectable RPC connection and pinned circuit hashes.
* **Turbine Cash:** live per the Range blog; shielded transfers, private DCA, withdrawal fee [V: [Range](https://range.org/blog/privacy-meets-compliance-the-winners-of-our-solana-privacy-hack-bounty)]. No SDK found [U].
* **Nullmask, Voidify, DARKPOOL:** DefiLlama "Privacy" category, Solana TVL $35k / $2.8k / $209 [V: DefiLlama]. Not investigated.

### 2.16 ShadowWire (Radr Labs)

* `@radr/shadowwire` 1.1.15 (repo last pushed 2026-01-23): `new ShadowWireClient({apiBaseUrl?})`, `deposit`, `withdraw`, `getBalance`, `transfer({sender, recipient, amount, token, type:'internal'|'external'})`, `getFeePercentage`, `getMinimumAmount`, client-side Bulletproof WASM `generateRangeProof` [V: [README](https://github.com/Radrdotfun/ShadowWire)].
* **Internal transfers** hide the amount. **External transfers:** "Amount is visible but sender remains anonymous. Works with any Solana wallet." This is the alias-funding mode [V].
* **Fees:** SOL 0.5%, USDC 1% [V].
* Custody model (pool PDA vs API ledger) and anonymity set are **[U]**. The API-centric design suggests a heavy reliance on Radr's backend.

### 2.17 Wallets and vapor

* **Hush** (hush.so): Chrome-extension wallet; auto-shielding SOL via Privacy Cash, burner receive addresses, NEAR Intents to ZEC; proxies RPC to hide IP [V: [docs](https://hush.so/docs), Chrome store]. No SDK, so not an adapter. (hushprivacy.xyz is an unrelated non-private wallet [V].)
* **GhostWare / GhostPay:** stealth payment links, "ShadowNet relays", PLONK/MPC claims; docs are marketing-level, with no SDK or program IDs found [V: [docs](https://ghostwareos.gitbook.io/docs)]. Skip.
* **Noctura:** token presale (Stage 1, $198k raised); "devnet shielded pools" is a roadmap item [V: [noc-tura.io](https://noc-tura.io), crypto.news Jan 2026]. Not live.
* **Elusiv:** sunset 2024-02-29, withdraw-only to Jan 2025, team became Arcium [V: [Elusiv post](https://medium.com/elusiv-privacy/sunsetting-elusiv-transitioning-towards-the-future-of-privacy-and-confidentiality-0b078e9bcfac), [Helius note](https://helius.dev/blog/privacy-on-solana-with-elusiv-and-light)].
* **Inco Lightning:** Solana **devnet beta** only; mainnet is Base [V: [docs.inco.org/introduction](https://docs.inco.org/introduction), 2026-06-13].
* **Solana Private Channels (SF):** operator-run state channel; escrow program on **devnet** `9tgHa1DcnaSSUtmMsst8ovKTe1Gfxzezn27KnH9xXYeU`; OtterSec + Cantina audits; "coming soon" [V: [overview](https://solana.com/docs/tools/private-channels/overview)]. Not a rail yet.

---

## 4. Cross-cutting gotchas for the alias design

1. **The alias needs SOL.** Perps and PM venues need SOL for fees and account rent. Options:
   * Withdraw some SOL through the rail too. This is a second op with its own fixed fee: Privacy Cash ≥0.01 SOL + 0.006 SOL; Cloak 0.005 SOL; Umbra wSOL to native needs ≥890,880 lamports.
   * Use a shared fee-payer/paymaster for alias txs. That links aliases to each other but not to main.
   * Do not top up the alias from main. That recreates the link.
2. **Amount and timing correlation is the main de-anonymiser** for every pool. All three main docs say so explicitly. The orchestrator, not the adapter, should:
   * randomise delay between deposit and withdraw;
   * never withdraw the exact deposited amount;
   * prefer round amounts;
   * keep a "money at rest" buffer;
   * optionally split across rails.
3. **Edges are public.** Main→pool deposit and pool→main exit are visible. That is fine: the goal is only to break main↔alias. **The exit path** is alias → (deposit) → pool → withdrawTo(main). The alias must open its *own* rail account (sign with the alias key), and the alias pays gas for its deposit.
4. **Rail keys come from wallet signatures** (Privacy Cash's SDK default is "Privacy Money account sign in", Cloak's fixed message, Nimbus account signature). Our Privacy Cash adapter does not use the generic message: the main wallet signs a per-plan SIWS-shaped note-key message (origin, wallet, random plan id), checked for a valid and deterministic signature, so every funding plan starts on an empty note key and the owner RPC never needs its nullifiers. Losing the plan id strands that plan's notes. For the alias, derive its keypair deterministically from a main-wallet signature (off-chain), then let the alias keypair sign the rail messages. Non-deterministic signers lose funds (Privacy Cash, Hinkal and Cloak all warn about this).
5. **Off-chain linkage:** relayers, indexers and gateways see IP + both ends of the session if the same browser does both. Houdini *requires* the user IP header. Mention it in the threat model; a different RPC per identity helps a little.
6. **Screening can refuse** (Privacy Cash relayer, Cloak, Nimbus screener, Encifher). The UI needs a "rail refused, try another rail" path. This is where a multi-rail design is an actual product feature.
7. **No devnet for Privacy Cash, Cloak or Nimbus (documented).** Budget ~$20–50 real funds for testing. Helius Rings is the only one with devnet/localnet, but it is not a rail.
8. **COOP/COEP (Nimbus)** isolates the page. Keep the Nimbus flow on its own route.

---

## 5. Ranked shortlist for a 5-day build

| Rank | Rail | Why | Integration effort | Main risks |
|---|---|---|---|---|
| **1** | **Privacy Cash** | Largest anonymity set (~$1.5M, ~590 tx/day), SOL+USDC+USDT, relayer-paid withdrawals to any address, audited, battle-tested SDK, prior hackathon integrations | **~1 day** (browser `privacycash/utils`, serve `/circuit2` zkeys, Next.js wasm postinstall, Node 24) | Mainnet-only testing; relayer screening; signature determinism; 0.006 SOL / ~0.4 USDC fixed fee |
| **2** | **Cloak** | Best DX: `createCloak` → `shield/withdraw/quote/balance`, browser proofs <3 s, relay-paid, `ref` idempotency, Privy support, cross-chain shield-in from Base/Polygon/Sui | **~0.5 day** | Small anonymity set (~29 tx/day), young (Aug 2026), mainnet-only, no CPI |
| **3** | **Umbra / Nimbus V2** | Strongest in-pool privacy (sender, recipient, amount and token hidden in Private Send), compliance story (screening, disclosure), 57 tokens, relayer-paid withdraws | **~1.5–2 days** | **Blocked on a gateway token (email dev@umbraprivacy.com today)**; COOP/COEP isolation; Chrome-only; registration step; external audits not yet published |
| **4** | **Houdini Private Send (x402)**, or **Aurora Confidential Intents** if we want cross-chain onboarding | A different trust model (CEX hops / NEAR shard) shows that "rails" are pluggable; deposit-address UX; x402 means no signup for Houdini | **~0.5–1 day** (REST + polling) | 5–50 min latency (bad for a live demo: pre-record); custodial-ish trust; Houdini gets the user IP; per-request x402 cost |

Honourable mention: **MagicBlock private payments**. REST-only and easy (~0.5 day), but amounts are visible and it relies on a TEE. Good as a "fast but weaker" option in a rail picker that shows privacy levels honestly.

**Not adapters:** Helius Rings Default Ring (sender and recipient public), Token-2022 CB (no USDC, counterparties public), Arcium/Inco/Light (infra), Hush/GhostWare/Noctura (no SDK or not live), Elusiv (dead).

---

## 6. Proposed common TypeScript adapter interface

Two shapes exist:

* **Pool rails** (Privacy Cash, Cloak, Nimbus, Veil, Hinkal, Encifher): a persistent private balance; `deposit` and `withdrawTo` are separate ops.
* **Route rails** (Houdini, Aurora, SilentSwap, MagicBlock): one-shot; funds go from a public wallet straight to `to`; no balance.

One interface covers both. Optional methods are absent on route rails.

```ts
// rails/types.ts
export type RailId = 'privacy-cash' | 'cloak' | 'nimbus' | 'houdini' | 'aurora-ci' | 'magicblock' | (string & {});
export type TokenSym = 'SOL' | 'USDC' | 'USDT';
export type Base58 = string;

export interface RailInfo {
  id: RailId;
  name: string;
  kind: 'pool' | 'route';
  network: 'mainnet' | 'devnet';
  trust: 'zk' | 'zk+tee-attesters' | 'tee' | 'custodial-route' | 'operator-shard';
  hides: { link: boolean; amount: boolean; token: boolean };    // for the main→alias hop as seen on-chain
  tokens: TokenSym[];
  relayerPaysWithdraw: boolean;     // recipient needs no SOL
  typicalLatencyMs: [min: number, max: number];
  requires: Array<'gateway-token' | 'api-key' | 'x402' | 'coop-coep' | 'node>=24' | 'chrome-only'>;
  anonymitySetHint?: { tvlUsd?: number; txPerDay?: number; asOf: string };
}

/** Anything that can sign: browser wallet (main) or the derived alias keypair. */
export interface RailSigner {
  address: Base58;
  signMessage(msg: Uint8Array): Promise<Uint8Array>;           // rail key derivation (must be deterministic!)
  signTransaction<T>(tx: T): Promise<T>;                          // v0 tx; kit or web3.js handled inside adapter
}

export interface FeeQuote {
  token: TokenSym;
  amountIn: bigint;            // leaves the payer (public wallet or private balance)
  amountOut: bigint;           // arrives at `to`
  fees: { protocol: bigint; relayer: bigint; fixed: bigint; networkLamports: bigint };
  min?: bigint; max?: bigint;
  expiresAt?: number;          // route rails
}

export type OpPhase =
  | 'building' | 'proving' | 'awaiting-signature' | 'submitted'
  | 'awaiting-deposit' | 'routing'                 // route rails
  | 'settled' | 'failed' | 'refused' | 'expired';

export interface OpHandle {
  rail: RailId;
  opId: string;            // tx sig, relayer id, or order id
  kind: 'deposit' | 'withdraw' | 'route';
  ref?: string;            // our idempotency key
}

export interface OpStatus {
  phase: OpPhase;
  txs: Base58[];
  amountOut?: bigint;
  error?: { code: string; retryable: boolean; reason?: 'screening' | 'insufficient' | 'min-amount' | 'relayer' | 'unknown' };
}

export interface RailSession {
  readonly rail: RailInfo;
  readonly owner: Base58;              // signer address this session acts for

  quote(req: { op: 'deposit' | 'withdraw' | 'route'; token: TokenSym; amount: bigint; to?: Base58 }): Promise<FeeQuote>;

  /** Pool rails only: public wallet → own private balance. */
  deposit?(req: { token: TokenSym; amount: bigint; ref?: string }): Promise<OpHandle>;
  /** Pool rails only. */
  balance?(): Promise<Partial<Record<TokenSym, bigint>>>;

  /**
   * Move `amount` of `token` to an arbitrary address with no on-chain link to `owner`.
   * Pool rails: spends the private balance (relayer-submitted).
   * Route rails: pulls from owner's public wallet (deposit-address / signed tx), delivers to `to`.
   */
  withdrawTo(req: { token: TokenSym; amount: bigint; to: Base58; fees?: 'added' | 'deducted'; ref?: string }): Promise<OpHandle>;

  status(op: OpHandle): Promise<OpStatus>;
  close(): Promise<void>;
}

export interface RailAdapter {
  readonly info: RailInfo;
  isAvailable(): Promise<{ ok: boolean; reason?: string }>;   // health, token present, browser features
  open(signer: RailSigner, opts?: { rpcUrl?: string; secrets?: Record<string, string> }): Promise<RailSession>;
}
```

How adapter methods map to each SDK:

| Adapter method | Privacy Cash | Cloak | Nimbus | Houdini | Aurora CI | MagicBlock |
|---|---|---|---|---|---|---|
| `open` | sign a per-plan SIWS-shaped note-key message (origin, owner, plan id; not the generic "Privacy Money account sign in", which any site can request) → `EncryptionService.deriveEncryptionKeyFromSignature`; load hasher | `createCloak({wallet, rpc})` | `loadNimbusSdk` → `openNimbusSession({gatewayToken})` → ensure registered | store API key or x402 payer | API key | challenge → login → bearer |
| `quote` | `/config` fees + mins (compute locally) | `cloak.quote` | `prepared` progress stage / fee policy | `GET /v2/quotes/private-send` | `POST /api/quote` (`dry:true`) | compute 0.1% + lamports |
| `deposit` | `deposit` / `depositSPL` | `cloak.shield` | deposit context + `deposit` | — | — | `POST /v1/spl/deposit` (optional) |
| `balance` | `getPrivateBalance[Spl]` | `cloak.balance` | balances helper | — | — | `/v1/spl/private-balance` |
| `withdrawTo` | `withdraw` / `withdrawSPL({recipient})` | `cloak.withdraw({to})` | `withdraw(ctx,{mint,amount,recipient})` | `POST /v2/exchanges/private-send` → pay `depositAddress` | pay `depositAddress` | `POST /v1/spl/transfer {visibility:"private", minDelayMs, split}` |
| `status` | tx confirm + indexer | receipt `status` / `txs` | `settlement.kind` | `GET order` / WebSocket | `GET status` | tx confirm + queue crank |

**Orchestrator (not part of the adapter):** `fundAlias({rail, main, alias, plan})` runs: `open(main)` → `deposit` → random wait → `withdrawTo(alias, USDC)` + `withdrawTo(alias, SOL for gas)`. `exitAlias` is the mirror: `open(alias)` → `deposit` → wait → `withdrawTo(main)`. This is where amount jitter, delay, multi-rail splitting and "rail refused → fallback" live. Persist `OpHandle`s in IndexedDB so a reload can resume.

**Rails that do not fit, and why:**

* **Helius Rings (Default Ring):** mechanically fits (deposit, balance, withdraw), but `hides.link = false`. The orchestrator must refuse it for alias funding. A future anonymous Custom Ring fits as a pool rail. Its CPI/escrow ability goes beyond this interface.
* **Token-2022 Confidential Balances:** no USDC; both ends must be configured, approved token accounts; counterparties public. No `withdrawTo(fresh address)` semantics.
* **Nimbus:** fits, but `open()` is heavy (gateway token, registration tx, COOP/COEP page, Chrome). It needs an isolated route, so the adapter must expose `requires: ['gateway-token','coop-coep','chrome-only']`.
* **Mixoor (Solana):** no relayer, so the withdrawing signer pays gas and `relayerPaysWithdraw=false`. Usable only if a throwaway funded signer submits, which is a link risk.
* **SilentSwap:** route fits, but Solana *payout* is unconfirmed; min 10 USDC.
* **Arcium, Inco, Light, Private Channels:** compute or state infrastructure, not value-moving rails.

---

## 7. Open questions (to resolve before/at build start)

1. **Nimbus gateway token:** email `dev@umbraprivacy.com` now. Lead time unknown. Without it, rank 3 drops out.
2. **Houdini Solana private-send tokens/min/ETA:** needs a quote call (x402 costs a few cents) to confirm SOL/USDC `hasSelfPrivate` and min amounts.
3. **Aurora:** can `confidentiality:"advanced"` be combined with delivery into a Rings balance in one quote? Is SOL→SOL / USDC→USDC on Solana supported as a confidential route? Requires a Widget Studio key.
4. **Privacy Cash proof time in browser** and indexer lag (deposit → spendable). Measure on mainnet with 2 USDC.
5. **Which perps/PM venues accept a fresh alias without KYC/geo checks, and what SOL rent they need.** This decides how much SOL each rail must deliver. Separate research file.
6. **Shared gas sponsor for aliases** (e.g. a Kora-style paymaster): acceptable if it links aliases to each other? Needs a team decision.
7. **Cloak auditor names** and current pool TVL (not on DefiLlama). Check the program's pool PDAs if Cloak is a headline rail.
8. **Rings anonymous Custom Ring timeline:** if it ships during judging, it becomes the "native Solana" rail story (CPI-able private escrow). Monitor `helius-labs/zolana` releases.

---

## 8. Method notes

* Primary docs were fetched as Markdown (`.md`/`llms.txt`) from helius.dev, nimbusprivacy.xyz, docs.cloak.ag, privacycash.mintlify.app, docs.magicblock.gg, docs.intents.aurora.dev, docs.houdini.com, docs.silentswap.com, solana.com, and others.
* npm metadata came from registry.npmjs.org. Source was read via the GitHub API for Privacy-Cash/privacy-cash-sdk, RizeLabs/encifher-swap-sdk-example, and Radrdotfun/ShadowWire.
* On-chain reads (read-only, public RPC, 2026-12-03): the Privacy Cash tree PDA (max deposit, nextIndex), the SOL vault balance, and `getSignaturesForAddress(limit 1000)` for Privacy Cash, Cloak, Nimbus and Rings to estimate tx/day. My tx/day numbers are one 1,000-signature window, so treat them as rough.
* TVL from `api.llama.fi/protocols` and `/protocol/{slug}`, and stats.umbraprivacy.com.
* No wallets, sign-ups or transactions were made.
