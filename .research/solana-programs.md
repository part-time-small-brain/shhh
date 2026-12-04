# How to write the pool program (Solana, late 2026)

Research date: **2026-12-04**. Read-only: no wallets, nothing signed or sent, nothing installed.
- **VERIFIED**: primary source (official docs, GitHub release, crates.io/npm registry, source in `/tmp/ref/*`), checked today.
- **UNVERIFIED**: secondary source or my inference. Nothing was compiled: we have no SBF toolchain here, so every "builds for sBPFv3" claim is unproven until day 1 step 1 below.

---

## 0. Decision for our build

| | Pick | Why |
|---|---|---|
| Framework | **Pinocchio `=0.9.3`** + **`phoenix-rise =0.15.0`** (`default-features=false, features=["cpi"]`). Fork `/tmp/ref/rise-public/programs/example-program`; it already has the PDA-signed Phoenix CPIs, return-data reads and LiteSVM tests | Phoenix's typed CPI wrappers take pinocchio **0.9** `AccountInfo`. They won't compile against Pinocchio 0.10+ (`AccountView`), Anchor 2 (pinocchio 0.11) or Quasar. Anchor 1.2.2 is the fallback (§1.3) |
| Program deps | `pinocchio-token =0.4.0`, `pinocchio-system =0.4.0`, `pinocchio-pubkey =0.3.0`, `solana-pubkey 4.2`, `borsh 1.7`, plus Phoenix's exact pins (`proc-macro-crate =3.4.0`, `toml_parser =1.0.6`, `indexmap =2.14.2`, `zeroize =1.8.2`). Copy their `Cargo.lock` | Same pinocchio 0.9 family, so types line up. Phoenix shipped breaking releases 0.12→0.15 between 11-30 and 12-02, so **don't bump during the hackathon** |
| Build | `cargo-build-sbf` **4.6.0** (installed on its own, not with the CLI) + platform-tools **v1.58** (Rust 1.95, LLVM 22). Run `cargo build-sbf --arch v3`, check `readelf -h … \| grep Flags` → `0x3`,. cargo-build-sbf ≥4.2 already passes `-z defs`, which catches unresolved syscalls | **Devnet already rejects** non-sBPFv3 deploys. Mainnet gate SIMD-0500 is "trending", with no date |
| CLI | Agave **v4.4.2** (stable since 11-27): `sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.2/install)"` | Mainnet runs Solana 1.0 (Agave ≥4.4.1 / Firedancer ≥26.10.8). v4.5 is rc |
| Tests | `phoenix-rise-litesvm-test =0.15.0` (pulls `litesvm =0.16.0`) for program + Phoenix CPI tests, run with `PHOENIX_MAINNET_BPF_PROGRAMS=1` to use the real mainnet Phoenix binaries. `proptest` for margin/fee math. One E2E pass on **Surfpool 1.9** (mainnet fork) | Phoenix fixtures only exist for LiteSVM. Surfpool has the current mainnet feature set, including direct mapping |
| Client | Codama macros in the program (`codama` crate **1.0.0**, `build.rs` → `idl/pool.json`) → `codama` **1.11.0** + `@codama/renderers-js` **2.9.1** → `@solana/kit` **8.6.0**, **v1 transactions** | Official Pinocchio+Codama pattern (solana-foundation/program-examples `games/gacha/pinocchio`). v0/ALTs are being removed (SIMD-0741 accepted) |
| Deploy | Devnet first (faucet.solana.com, since the RPC airdrop is closed). Mainnet: `solana program deploy --program-id <kp> --with-compute-unit-price <µlamports> --use-rpc --max-sign-attempts 50` through Helius. One disclosed upgrade key, then Squads v4 after the hackathon. Verify with `solana-verify` 0.6.1 + `[workspace.metadata.cli] solana = "4.3.0"` | Rent is 5,080 lamports/byte, about **0.0052 SOL/KiB** (soon 2,575). Blockhashes now expire in about 30 s (150 slots × 200 ms) |

**What changes in our design** (from the runtime facts below):
1. **Don't use ALTs or v0.** Build v1 transactions: 4,096 bytes, 64 accounts now, 96 with SIMD-0596, 128 and 8,192 bytes accepted. In v1 the CU limit and loaded-data limit must be set explicitly, because they **default to 0**. The Kora sponsor must read limits from `transactionConfig`, not from ComputeBudget instructions.
2. **The liquidation bot can't rely on `getProgramAccounts`.** It is deprecated in Agave v4.5 and will be removed in v5.0. Keep an on-chain registry or a Helius webhook/index of UserAccounts. For the hackathon the bot calls it once at start and then follows `programSubscribe` (decision 2026-12-04, see `plan.md` WS2).
3. **Size UserAccounts once at init and never resize.** Under direct mapping (live since 11-25) a write to a read-only or foreign account fails, and so does a read past `data_len`. Reallocation must stay inside the growth limits.
4. **Read rent from the Rent sysvar.** Never hard-code it: rent step 3 (5,080 → 2,575) is "trending" for mainnet and already live on devnet.
5. **CPI depth is still 4 on mainnet.** Our program is depth 1, Phoenix 2, Phoenix's token/Ember CPIs 3. If anything ever wraps our program (a smart wallet, Kora), that uses up a level. Local validators already run with depth 8, so test with the gate off.
6. **Plan for the mark-price read, not just the order.** Phoenix exposes margin through a Hawkeye CPI plus return data (`hawkeye::decode_hawkeye_return_data`). Account views come from `phoenix-rise-accounts`. Neither depends on pinocchio, so both work under any framework.

---

## 1. Framework choice

### 1.1 What `phoenix-rise` needs (VERIFIED, `/tmp/ref/rise-public` @ `84e95e5`, 2026-12-02)

| Fact | Source |
|---|---|
| Workspace pins `pinocchio = "0.9.3"`, and the lock resolves `pinocchio 0.9.3` | `rust/Cargo.toml`, `rust/Cargo.lock:3157` |
| `phoenix-rise-ix` features: `cpi = ["dep:pinocchio"]`, `solana = ["dep:solana-instruction"]` (3.4), `accounts` | `rust/ix/Cargo.toml` |
| `phoenix-rise` features: `cpi = [accounts, ix/accounts, ix/cpi]`; `ix = [ix/accounts, ix/solana]` | `rust/sdk/Cargo.toml` |
| `ix::cpi` imports `pinocchio::account_info::AccountInfo`, `pinocchio::cpi::{slice_invoke_signed, get_return_data}`, `pinocchio::instruction::{AccountMeta, Instruction, Signer}`. It has typed wrappers (`phoenix::PlaceMarketOrder`, `RegisterTrader`, …) and `CpiScratch<MAX_ACCOUNTS, MAX_DATA_LEN>` for stack buffers | `rust/ix/src/cpi.rs:1-120,918-945` |
| The non-CPI builders (`create_place_market_order_ix`, …) return a Rise `Instruction` (`Vec` accounts/data) that converts `Into<solana_instruction::Instruction>` under feature `solana`. No pinocchio involved | `rust/ix/src/types.rs:179-199`, `rust/ix/src/lib.rs` |
| `phoenix-rise-accounts` and `phoenix-rise-math` depend only on borsh, bytemuck, `fixed =1.29.0`, rust_decimal and `solana-pubkey >=3,<5`, so they're framework-agnostic | crates.io deps API |
| Examples: `example-program`, `trader-onboarder` (static PDA as delegated authority, seed `"trader-onboarder"`), and `close-position-and-withdraw`, which uses `pinocchio-token 0.4.0` and ships a hand-written **Anchor-compatible IDL** | `programs/*/Cargo.toml`, READMEs |
| Account layout: fixed prefix, then a **dynamic tail** of `global_trader_index` + `active_trader_buffer` accounts. `PlaceMarketOrder` = 8 fixed + tail | `cpi.rs:918-939` |

`pinocchio 0.9.3` (2026-03-13) is a 0.9 backport. Its `syscalls.rs` has a `#[cfg(target_feature = "static-syscalls")]` path, which is what sBPFv3 needs (VERIFIED, crate source diff 0.9.2→0.9.3). The lock also pulls `solana-define-syscall` 4.0.1/5.1.0, which is at least the v3 minimum of 3.0.0. Solana's upgrade page lists "Pinocchio v0.10" as the minimum ([sbpfv3-programs](https://solana.com/upgrades/sbpfv3-programs)), so **0.9.3 building v3 is UNVERIFIED and has to be the first thing we prove**.

### 1.2 Options (versions VERIFIED via crates.io/GitHub API, 2026-12-04)

| Framework | Latest | Built on | Works with `phoenix-rise` cpi? | Maturity | Verdict |
|---|---|---|---|---|---|
| **Pinocchio** | 0.12.0 (10-28). 0.9.3 is the 0.9 line | none (`solana-account-view`, `solana-address` from 0.10) | **Only 0.9.x.** 0.10+ renamed `AccountInfo`→`AccountView`, and 0.11 made it `&mut` | Anza, 979★. Token-2022 v12 and p-ATA are written in it | **Use 0.9.3** |
| Anchor 1.x | **1.2.2** (10-28). Repo moved to `otter-sec/anchor` | solana-* 3.x crates (opt-in `solana-v4` feature) | Builders only: `ix` feature + `invoke_signed` (§1.3) | Stable. 1.0 shipped 2026-04-02 | Fallback |
| Anchor 2.0 | 2.0.0-rc.4 (11-14), no GitHub release | **pinocchio ^0.11**, `no_std`, zero-copy by default, Crucible fuzzing built in | No (pinocchio 0.11 types) | RC, docs say "alpha" ([v2 docs](https://v2.anchor-lang.com/docs/v2/get-started/first-program)) | No |
| Quasar (Blueshift) | git only. crates.io `quasar-lang 0.0.0` is a placeholder | own zero-copy runtime | No | README: "**Beta**… not audited. APIs may change" ([repo](https://github.com/blueshift-gg/quasar)) | No |
| Star Frame | 0.30.0 (02-25) | **pinocchio ^0.9.2** | Types are compatible | 79★, Star Atlas, steep learning curve | Not for a first program |
| Typhoon | 0.3.0 (04-07) | pinocchio ^0.10 | No | 74★, last push 07-22 | No |
| Steel | 4.0.9 (06-16) | solana-program ^2.1 | No | Regolith/ORE | No |
| Native `solana-program` | 6.0.0 (11-23) | — | Builders only | — | No benefit over Anchor |

The Solana Foundation's own agent skill defaults to "Anchor 1.2.x, Pinocchio 0.11+ for performance" ([solana-dev-skill SKILL.md](https://github.com/solana-foundation/solana-dev-skill), v2.9.0, 12-03). We go against that default only because Phoenix forces pinocchio 0.9.

### 1.3 Can Anchor 1.x use phoenix-rise without `cpi`? Yes, in principle (UNVERIFIED by build)

- `anchor-lang 1.2.2` depends on `solana-instruction ^3`, `solana-cpi ^3` and `solana-account-info ^3` (crates.io). `phoenix-rise-ix` with `solana` uses `solana-instruction 3.4`, so the types unify.
- Pattern: `phoenix-rise = { version="=0.15.0", default-features=false, features=["ix","math"] }`. Build with `create_place_market_order_ix(params)?.into()`, then call `anchor_lang::solana_program::program::invoke_signed(&ix, &account_infos, &[&[b"pool", &[bump]]])`. Pass the dynamic Phoenix accounts as `ctx.remaining_accounts`.
- Costs: heap `Vec`s per CPI (32 KiB heap is fine), more CUs and stack for Anchor's account deserialization, no typed account-order wrappers, and you write the return-data decoding yourself (`get_return_data` + `decode_hawkeye_return_data`). Phoenix's LiteSVM fixtures still work, since they're framework-independent.
- Security notes for this path: use ≥1.0.2 (CVE-2026-45137: `Program<System>` accepted any executable, [GHSA-c6rc-8jpp-2fgc](https://github.com/advisories/GHSA-c6rc-8jpp-2fgc)), and ≥1.2.2 if a typed account gets reassigned through a CPI under direct mapping ([direct-mapping](https://solana.com/upgrades/direct-mapping)).

### 1.4 Recommendation

**Pinocchio 0.9.3 + phoenix-rise cpi, starting from Phoenix's example-program.** For our program the hard part is the Phoenix CPI: PDA signer, the dynamic index/buffer tail, return-data margin reads. Phoenix has already written and tested exactly that against pinocchio 0.9. Validation is manual, so it follows the Blueshift pattern (one `TryFrom<&[AccountInfo]>` struct per instruction that does every check in §5). Their Pinocchio course is written against the 0.9-era API (`AccountInfo`, `Pubkey`) ([Pinocchio 101](https://learn.blueshift.gg/en/courses/pinocchio-for-dummies/pinocchio-101)). **Switch to Anchor 1.2.2 + builders** only if 0.9.3 can't be made to build sBPFv3 on day 1.

```toml
# programs/pool/Cargo.toml (sketch; mirrors rise-public example-program)
[lib] crate-type = ["cdylib", "lib"]
[dependencies]
pinocchio = "=0.9.3"
pinocchio-pubkey = "=0.3.0"
pinocchio-token = "=0.4.0"
pinocchio-system = "=0.4.0"
phoenix-rise = { version = "=0.15.0", default-features = false, features = ["cpi"] }
borsh = { version = "1.7", features = ["derive"] }
solana-pubkey = { version = "4.2", features = ["curve25519"] }
codama = "1.0.0"                       # derive macros only, no runtime cost (UNVERIFIED w/ pinocchio 0.9)
proc-macro-crate = "=3.4.0"; toml_parser = "=1.0.6"; indexmap = "=2.14.2"; zeroize = "=1.8.2"
[dev-dependencies]
phoenix-rise = { version = "=0.15.0", default-features = false, features = ["core"] }
phoenix-rise-litesvm-test = "=0.15.0"   # litesvm =0.16.0
solana-instruction = { version = "3.4", default-features = false, features = ["std"] }
proptest = "1.11"
[profile.release]
overflow-checks = true                  # as in solana-foundation program-examples
lto = true; codegen-units = 1
```

---

## 2. Toolchain and runtime state

### 2.1 Versions (VERIFIED, GitHub releases / crates.io, 2026-12-04)

| Component | Current | Notes |
|---|---|---|
| Agave | **v4.4.2** stable (11-27, "URGENT upgrade"). v4.5.0-rc.1. v5.0.0-alpha.1 | [releases](https://github.com/anza-xyz/agave/releases). Mainnet = **Solana 1.0** protocol version (Agave ≥4.4.1, Firedancer ≥26.10.8) ([upgrades](https://solana.com/upgrades)) |
| Solana CLI install | `sh -c "$(curl -sSfL https://release.anza.xyz/<ver>/install)"`, or the all-in-one `curl … https://solana-install.solana.workers.dev \| bash` (Rust, CLI, Anchor, Surfpool, Node) | [anza install](https://docs.anza.xyz/cli/install), [solana.com installation](https://solana.com/docs/intro/installation). The all-in-one script installs globally, so it's for nero's own machine |
| cargo-build-sbf | **4.6.0** (11-07). Separate crate and repo. Host MSRV is Rust 1.95 (local rustc is 1.95.0) | `cargo install cargo-build-sbf --force --locked`. Agave 4.5 stops bundling it. Check `which cargo-build-sbf` ([Anza activation update](https://anza.xyz/blog/solana-mainnet-activation-update-agave-v4-5)) |
| platform-tools | **v1.58** (10-11): Rust 1.95.0, LLVM 22. v3 minimum is **v1.56** (Rust 1.89, LLVM 20) | [platform-tools](https://github.com/anza-xyz/platform-tools/releases), [Anza sBPFv3 guide](https://anza.xyz/blog/migrating-solana-programs-to-sbpfv3) |
| **sbpf-linker** (Blueshift) | 0.2.8 (11-13). Since **0.2.3 (10-09)** it builds `no_std` programs with **upstream `cargo +nightly build`**, no forked rustc/LLVM, and defaults to sBPF v3. Needs `solana-compiler-builtins` | [repo](https://github.com/blueshift-gg/sbpf-linker), [Solana Compass](https://solanacompass.com/news/sbpf-linker-023-blueshift-says-solana-programs-now-build-on-upstream-rust-and-llvm). **Skip for us**: Phoenix crates use `std`/alloc, it's nightly-only, and Anza hasn't adopted it (UNVERIFIED that std programs work) |

### 2.2 2026 runtime changes that touch program design

| Change | Status (mainnet) | Impact on us | Source |
|---|---|---|---|
| **200 ms slots** (SIMD-0525) | Live since 10-09 (epoch 1053) | Blockhash lifetime is about 30 s (UNVERIFIED arithmetic). Never compute time as slots × 400 ms; use the Clock sysvar | [Solana Compass](https://solanacompass.com/news/solanas-200ms-slot-time-is-live-on-mainnet-at-epoch-1053-completing-simd-0525), [upgrades](https://solana.com/upgrades) |
| **Alpenglow** (about 150 ms finality) | Live since 10-21 | Faster confirmations for keeper/liquidation flows | [upgrades](https://solana.com/upgrades) |
| **v1 transactions**: 4,096 B, no ALTs, limits in message config | Live since 09-15 (epoch 1035) | CU limit and loaded-data limit default to **0** in v1, so set both. kit ≥8.0 needed | [larger-transaction-sizes](https://solana.com/upgrades/larger-transaction-sizes), [versioned-transactions](https://solana.com/docs/core/transactions/versioned-transactions) |
| v1 96 accounts (SIMD-0596) | New gate in v4.5, no date | 64 today | [v1-account-limit](https://solana.com/upgrades/v1-account-limit) |
| **Remove v0 (SIMD-0741)**, v1 8,192 B (SIMD-0742), 128 accounts | **Accepted**, no date | Don't build ALT tooling | [Changelog 12-03](https://solana.com/news/solana-changelog-december-3-2026) |
| **Direct mapping** (SIMD-0219/0460) | Live: VASA at epoch 1096 (11-24), direct mapping at 1097 (11-25) | Out-of-bounds reads, writes to read-only accounts and cross-region access now fail. Stack-frame gaps are gone. Test every instruction | [direct-mapping](https://solana.com/upgrades/direct-mapping) |
| **sBPFv3-only deploys** (SIMD-0500) | Devnet+testnet: active. Mainnet: trending, no date | Build `--arch v3` | [sbpfv3-programs](https://solana.com/upgrades/sbpfv3-programs) |
| **Rent step 3**: 5,080 → 2,575 lamports/byte (SIMD-0437) | Devnet live (12-03 changelog). Mainnet trending. Step 4 (1,322) is a v4.5 gate | Read `Rent::get()` | [reduced-rent](https://solana.com/upgrades/reduced-rent), [Anza update](https://anza.xyz/blog/solana-mainnet-activation-update-agave-v4-5) |
| **CPI depth 4 → 8** (SIMD-0268) | Not active anywhere except `solana-test-validator`, which enables all gates | Mainnet is still 4 | [cpi-nesting-depth](https://solana.com/upgrades/cpi-nesting-depth) |
| Direct account pointers (SIMD-0449) | Live 12-01 (epoch 1102) | Only Pinocchio **0.12** `entrypoint_with_r2` benefits, so not us | [Solana Compass](https://solanacompass.com/news/simd-0449-is-live-on-solana-mainnet-giving-programs-direct-account-pointers-from-epoch-1102) |
| Program upgrades resize themselves (SIMD-0433) | Trending | No `extend` step on upgrade | Anza update |
| New syscalls | SHA-512 (SIMD-0512) live about 12-02. BN254 G2 + BLS12-381 live (Agave 4.1). secp256r1 (SIMD-0565) new gate in v4.5 | Not needed | Anza update, [upgrades](https://solana.com/upgrades) |
| ZK ElGamal proof program | Re-enabled in **June 2026** | Only if v2 adds confidential balances | [Solana Compass](https://solanacompass.com/news/solana-activates-bn254-bls12-381-and-zk-elgamal-three-cryptographic-primitives-now-live) (UNVERIFIED secondary) |
| Loader v4 | "not yet released on mainnet" | Use loader-v3 (upgradeable) | [program-deployment](https://solana.com/docs/core/programs/program-deployment) |
| Limits (unchanged) | 1.4 M CU/tx, 200 k default per instruction, heap 32–256 KiB, 64 MiB loaded data/tx, 10 MiB/account. Block 100 M CU | | [compute-budget](https://solana.com/docs/core/fees/compute-budget), [Anza update](https://anza.xyz/blog/solana-mainnet-activation-update-agave-v4-5) |
| RPC: `getProgramAccounts`, `getTokenAccountsByOwner` and other account scans | Deprecated in Agave v4.5, removal planned for v5.0 | Liquidation-bot design (see "What changes" #2) | Anza update |
| Durable nonce deprecation | In development (about 6-month window) | Durable nonces were the Drift attack vector | [upgrades](https://solana.com/upgrades) |
| Agave 4.5 CLI | Builds v1 by default. `program deploy` no longer creates an ephemeral program id (pass `--program-id`). Test validator runs Alpenglow | | Anza update |

### 2.3 Breakpoint 2026 (VERIFIED)
- **Olympia London, 15–17 Nov 2026** (main stage 16–17). Theme "Token Supercycle" ([schedule](https://solana.com/breakpoint/schedule)). Next year: San Francisco.
- Dev-relevant items. The main stage was mostly TradFi and AI; there was no framework or tooling keynote (UNVERIFIED completeness; [ERPC index of all 76 main-stage talks](https://erpc.global/en/news/2026/11/18/erpc-solana-breakpoint-2026-recap-20261118)):
  - **"mainnet-beta → mainnet", Solana 1.0** (Lily Liu, day 1). 1.0 is a protocol version shared by Agave and Firedancer, covering 200 ms blocks, 4 KB txs, about 10× cheaper rent and 150 ms finality.
  - **Anza "State of the Solana Network"** (Brennan Watt, day 2, 6:33:02 in the stream). 2026: Alpenglow, 200 ms slots. 2027: SIMD-0437 rent cuts (about 7× "within two weeks"), Rotor (replaces Turbine), Constellation (in-protocol ordering, multiple proposers), an ATA rewrite, more accounts per transaction, about 500 M CU/s. "We don't do multi-year roadmaps, we do releases" ([Crypto Briefing](https://cryptobriefing.com/anza-solana-upgrades-roadmap-2027/)).
  - **"Scaling Perps on Solana"**, Eugene Chen (Ellipsis Labs / Phoenix), day 2 at 5:43:55 ([YouTube](https://www.youtube.com/watch?v=k_8KMLxXtUY)). Worth 5 minutes for context on Phoenix.
  - Solana Foundation CISO talk on DPRK attackers (day 1, 7:10:42). Relevant to the Drift-style admin-key risk.
- Tooling landed around Breakpoint through the weekly changelogs rather than on stage: Anchor 2.0 rc.3/rc.4 (11-14), Pinocchio 0.12, cargo-build-sbf split, LiteSVM 0.18.x, Mollusk 0.18, Surfpool 1.8/1.9, Codama 1.0 (Rust) and 2.0-rc ([Changelog 11-26](https://solana.com/news/solana-changelog-november-26-2026), [12-03](https://solana.com/news/solana-changelog-december-3-2026)).

---

## 3. Testing

| Tool | Version | What it is | Use for us |
|---|---|---|---|
| **LiteSVM** | 0.18.3 (Rust, 12-01). npm `litesvm` 1.6.3. **Phoenix pins `=0.16.0`** | In-process SVM, multi-instruction transactions, sysvars, `warp_to_slot`, `add_program_from_file` | **Primary.** `phoenix-rise-litesvm-test` gives a Phoenix localnet fixture (markets, oracle/spline price moves `move_market_price_usd`, `airdrop_usdc_to_actor`) |
| Mollusk | 0.18.1 (12-03), solana 5.x crates | Single-instruction harness, CU benches, fixtures for Firedancer conformance | Optional: CU benchmarks of pure instructions. Its crate line (5.x) conflicts with Phoenix's (4.x), so use a separate crate if at all |
| **Surfpool** | 1.9.0 (12-02). npm `@solana/surfpool` 1.9.0 | Local validator that **lazily forks mainnet** (no clone lists), 26 `surfnet_*` cheatcodes (set account/token balance, time travel), kit plugin. Default runner for `anchor test` in 1.x. A recent fix (11-26 changelog) makes `solana program deploy` work against it | Final E2E: deploy our .so locally and trade against **real** Phoenix markets and accounts ([docs](https://solana.com/docs/tools/surfpool/rpc/overview), [cheatcodes](https://solana.com/docs/tools/surfpool/rpc/cheatcodes)) |
| solana-program-test | 4.4.2 | Old BanksClient harness | Don't use |
| QuasarSVM | git, 23★ | Blueshift VM | No |
| **Trident** (Ackee) | 0.12.0 stable (2025-11), 0.13.0-rc.4 (05-18) | Manually guided fuzzing. Anchor-first, solana-sdk 2.3 deps | Skip for the hackathon |
| **Crucible** (Asymmetric Research) | v0.2.x, LibAFL + LiteSVM 0.15.2, coverage-guided invariants | Anchor-first. Slated as `anchor fuzz` in Anchor 2 | Skip |
| `proptest` | 1.11 (Phoenix uses it) | Property tests on host | **Use** for margin, PnL, fee, funding and rounding invariants on pure Rust functions |

**Loading mainnet programs (Phoenix) into tests**
- `phoenix-rise-litesvm-test`: by default it looks for local `.so`s. `PHOENIX_MAINNET_BPF_PROGRAMS=1` fetches Eternal, Ember, Hawkeye and Flight from mainnet (`PHOENIX_MAINNET_RPC_URL`, default `api.mainnet-beta.solana.com`, which strips the 45-byte ProgramData header) and caches them 24 h in `target/deploy/.cache` (override with `PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR`) (VERIFIED, `rust/litesvm-test/src/programs.rs`).
- Generic: `solana program dump <ID> phoenix.so -um` then `svm.add_program_from_file(id, "phoenix.so")`. Copy accounts with `solana account <addr> --output json` + `svm.set_account`.
- Surfpool: just `surfpool start`. Any account you touch is pulled from mainnet. `surfnet_cloneProgramAccount` exists.
- **Feature-set caveat (VERIFIED, litesvm 0.16.0 source):** `LiteSVM::new()` uses a **hard-coded mainnet feature snapshot** that ends at `reduce_slot_time_to_350ms` (about Aug 2026). It lacks direct mapping and the later gates. So either run the final pass on Surfpool/devnet, or add the gates with `with_feature_set` (UNVERIFIED that agave-feature-set 4.2 exposes them).
- `cargo-build-sbf` v4.2+ passes `-z defs`, which catches unresolved syscalls (`call -1` hangs until `CallDepthExceeded`). LiteSVM, Mollusk and Surfpool also surface them ([Anza](https://anza.xyz/blog/migrating-solana-programs-to-sbpfv3)).

---

## 4. Clients and IDLs

| Path | Tooling (VERIFIED versions) | Fit |
|---|---|---|
| **Codama macros → Codama IDL** | `codama` crate **1.0.0** (11-05; 2.0.0-rc.0 is out, avoid). `#[derive(CodamaInstructions)]` on the instruction enum, `#[codama(account(name, signer, writable, default_value = pda(...)))]`, `#[derive(CodamaAccount)]`. A `build.rs` calls `Codama::load(src)?.get_json_idl()` and writes `idl/pool.json` | **Use.** Pattern: [program-examples games/gacha/pinocchio](https://github.com/solana-foundation/program-examples/tree/main/games/gacha/pinocchio) (`build.rs`, `scripts/generate-clients.ts`) |
| Anchor IDL | `anchor build` → `target/idl/*.json`. The 1.x IDL is stored in the Program Metadata program | Anchor fallback only. Codama auto-converts Anchor IDLs |
| Shank | 0.4.9 (09-09, Metaplex) | Older native path. Codama macros replace it |
| Hand-written Anchor-format IDL JSON | — | Plan B. Phoenix did this (`programs/close-position-and-withdraw/idl/*.json`) |

TS client for `@solana/kit` (npm versions VERIFIED: `codama` 1.11.0, `@codama/renderers-js` 2.9.1, `@codama/nodes-from-anchor` 1.5.6, `@solana/kit` 8.6.0):
```ts
// scripts/generate-client.ts  (tsx)
import { createFromJson } from 'codama';
import { renderVisitor } from '@codama/renderers-js';
import fs from 'node:fs';
const codama = createFromJson(fs.readFileSync('idl/pool.json', 'utf8')); // Anchor IDL also accepted
await codama.accept(renderVisitor('clients/ts/src/generated'));
```
The output follows the `@solana-program/*` conventions: `get{Ix}Instruction`, `fetch{Account}`, `find{Name}Pda`, `{PROGRAM}_ERROR__*` ([kit/codama.md](https://github.com/solana-foundation/solana-dev-skill/blob/main/skills/solana-dev/references/kit/codama.md)). Send with a kit 8 plugin client: `createClient().use(signer(...)).use(solanaRpc({ rpcUrl, transactionConfig: { version: 1 } }))` ([solana-dev-skill](https://github.com/solana-foundation/solana-dev-skill)). For Phoenix itself, use the Rise TS SDK in `/tmp/ref/rise-public/ts`. Don't generate a client for it.

---

## 5. Security

### 5.1 Must-do checklist (Pinocchio: none of this is automatic)

| # | Check | How, in our program |
|---|---|---|
| 1 | **Owner** of every account we read as our state | `acc.owner() == &crate::ID`. Token accounts are owned by Token/Token-2022. Phoenix accounts are owned by the Phoenix program ID (constant) |
| 2 | **Signer** | Alias on deposit/withdraw/order, keeper key on admin paths: `is_signer()`, **and** bind it to the data (`user_account.authority == alias.key()`). Signing alone proves nothing |
| 3 | **Writable / read-only** | Assert `is_writable()` where we write and `!is_writable()` where we don't. Under direct mapping an accidental write to a read-only account now aborts |
| 4 | **PDA + canonical bump** | `find_program_address` **once at init**, store the bump, later `create_program_address(seeds+[bump])` and compare. Never trust a bump from instruction data. Seeds: `["pool"]`, `["user", alias]` (no PDA sharing across users) |
| 5 | **Discriminator / type cosplay** | First byte (or 8 bytes) = account type tag. Check tag + exact `data_len` before casting. Reject all-zero |
| 6 | **Reinit / init front-running** | Init only if `lamports==0` or `data` uninitialized. Handle pre-funded PDAs (lamport griefing): top up the deficit, then `Allocate`+`Assign` via `invoke_signed` |
| 7 | **Arithmetic** | `checked_*` everywhere, `overflow-checks = true` in release, `u128` intermediates for price × size, **round in the protocol's favour** (down on payouts, up on debts), `try_from` instead of `as` |
| 8 | **Arbitrary CPI** | Compare every program account we invoke (`phoenix_program`, token, system, ember, hawkeye) to a **hard-coded ID**. Phoenix's examples validate program IDs, Ember PDAs, mints and global config before any CPI |
| 9 | **CPI privilege** | Only the Pool PDA signs. Pass Phoenix the minimum writable set, and never forward the alias signer to a program the user picked |
| 10 | **State around CPIs / reentrancy** | Finish our ledger writes before the Phoenix CPI, then re-read state from Phoenix return data or account views (Hawkeye margin). Release all `try_borrow_mut_data` borrows before invoking (pinocchio 0.9.3 `cpi.rs:319` returns `AccountBorrowFailed` if an account is still borrowed, VERIFIED). Block self-CPI (A→A) |
| 11 | **Duplicate mutable accounts** | Assert distinct keys for every pair of writable accounts (e.g. `user_account != other_user_account` in liquidate, `src_token != dst_token`) |
| 12 | **Close / revival** | Zero the data, move all lamports, `assign` to the system program (or resize to 0). Re-check the tag on every use |
| 13 | **remaining_accounts / dynamic tail** | Phoenix's `global_trader_index`/`active_trader_buffer` tail: check the expected count (Phoenix derives it from header superblocks in global config, see trader-onboarder README) and the owners. Never iterate unbounded |
| 14 | **Sysvars** | `Clock::get()` / `Rent::get()` syscalls, not account arguments (sysvar spoofing) |
| 15 | **Token specifics** | Check the mint is the canonical USDC / Phoenix token **and** the token-account owner (Phoenix example: "requires the signing trader authority to own the Phoenix-token account"). Use `transfer_checked`. Track balances in our ledger, never from raw `amount` (donation attacks) |
| 16 | **Oracle / mark staleness** | Reject when the Phoenix mark is older than N slots (design: withdraw fails only if "mark is stale while they hold a position"). Remember slots are 200 ms now |
| 17 | **Admin powers** | Admin must not be able to move user funds or raise fees above a hard-coded cap. Keep the upgrade key separate from the keeper key |
| 18 | **`unsafe`** | Every pointer cast: check bounds and alignment, then `bytemuck`/`#[repr(C)]` Pod with explicit padding. Direct mapping now traps out-of-bounds reads |

Sources (all VERIFIED reachable today): [solana.com/security.md](https://solana.com/security.md); [solana-dev-skill security.md](https://github.com/solana-foundation/solana-dev-skill/blob/main/skills/solana-dev/references/security.md) (has a **Pinocchio-specific** section: sysvar spoofing, bump canonicalization, lamport griefing, writable enforcement, and a 2026 list: transient owner spoofing, stale state around CPIs, unsafe arbitrary invoke); [Blueshift Program Security course](https://learn.blueshift.gg/en/courses/program-security/introduction); [Helius: Hitchhiker's Guide to Solana Program Security](https://www.helius.dev/blog/a-hitchhikers-guide-to-solana-program-security); [Neodyme common pitfalls](https://neodyme.io/en/blog/solana_common_pitfalls/); [Sec3 audit methodology](https://www.sec3.dev/blog/how-to-audit-solana-smart-contracts-part-1-a-systematic-approach); [coral-xyz/sealevel-attacks](https://github.com/coral-xyz/sealevel-attacks); [CPI execution and privileges](https://solana.com/docs/core/cpi/cpi-execution).

### 5.2 2026 incidents relevant to a vault + perp + CPI design

| When | What | Lesson for us | Source |
|---|---|---|---|
| 2026-04-01 | **Drift** about $285 M. DPRK social engineering got Security Council members to **pre-sign durable-nonce txs** (2/5 multisig, zero timelock). The attacker then listed a fake collateral token (CVT) with a manufactured oracle price and withdrew real assets | Admin cannot add collateral types or move funds. Hard-coded USDC-only collateral. Mark price only from Phoenix on-chain. Timelock + Squads. Squads has a `nonce-guard` repo (exists; purpose UNVERIFIED) | [Chainalysis](https://www.chainalysis.com/blog/lessons-from-the-drift-hack/) |
| 2026-06-10 | **Raydium** legacy AMM V3, $1.34 M. Insufficient LP-mint validation on **deprecated** pools | Validate mints. Close or disable old code paths | [The Block](https://theblock.co/news/ecosystems/2026-06-10-raydium-dex-1-34-million-exploit-retired-amm-program-treasury-cover-losses-404304) (UNVERIFIED root-cause detail) |
| 2026-05 | **CVE-2026-45137**: Anchor 1.0.0–1.0.1 `Program<System>` accepted any executable, enabling arbitrary CPI | Pin framework patch versions. Compare program IDs explicitly | [GHSA](https://github.com/advisories/GHSA-c6rc-8jpp-2fgc) |
| 2026-07 | Ostium (perp DEX, not Solana), $18 M. Compromised oracle signer | Don't trust off-chain-signed prices | [Yahoo/Decrypt](https://finance.yahoo.com/markets/crypto/articles/another-defi-exploit-perp-dex-170125980.html) (UNVERIFIED) |
| 2026-11-05 | **Loopscale** paused USDC/SOL vaults after a week-long campaign (30 k malicious API req/day). Its 2025 exploit was mispriced collateral | Pausing deposits is fine, but our design forbids pausing withdrawals. Rate-limit the server | [Solana Compass](https://solanacompass.com/news/loopscale-pauses-protocol-after-week-long-attack-campaign-on-its-sol-and-usdc-genesis-vaults) |
| 2026 total | At least 13 Solana-only DeFi hacks, $347 M. Over half on protocols live for more than a year | — | [Immunefi](https://immunefi.com/blog/research/2026-solana-hacks/) |

---

## 6. Deploy and ops

| Topic | Current answer | Source |
|---|---|---|
| **Rent cost** | `min_balance = (128 + bytes) × lamports_per_byte`. Mainnet **5,080** → **0.0052 SOL per KiB**. After step 3, **2,575** → 0.0026 SOL/KiB (devnet already). Example: an 18,504-byte .so costs 0.0947 SOL. A 200 KiB program costs about 1.04 SOL now, about 0.53 after step 3. Have about 2× in the wallet during deploy for the buffer account, which is refunded (UNVERIFIED). User account (≈200 B): 0.00167 SOL | [deploying](https://solana.com/developers/docs/programs/deploying), [reduced-rent](https://solana.com/upgrades/reduced-rent) |
| Deploy cheaply | Measure `wc -c target/deploy/pool.so`. `lto=true`, `codegen-units=1`, `strip`. Reclaim failed buffers with `solana program close --buffers`. Resume with `--buffer <kp>`. Devnet SOL comes from faucet.solana.com (`solana airdrop` only works on localnet) | [deploying](https://solana.com/developers/docs/programs/deploying) |
| Landing deploys | `--with-compute-unit-price <µlamports>` (check the Helius priority fee API), `--use-rpc` (needs a **stake-weighted** RPC such as Helius or Triton), `--max-sign-attempts` (blockhashes last about 30 s) | same |
| Program ID | Keep `target/deploy/pool-keypair.json` safe. CLI 4.5 won't create an ephemeral id (pass `--program-id`) | Anza update |
| Upgrade authority | Hackathon: one disclosed key (per design.md). After: `solana program set-upgrade-authority <ID> --new-upgrade-authority <squads vault>`. Squads **v4** is current (repo active 11-09). [solana-foundation/squads-program-action](https://github.com/solana-foundation/squads-program-action) proposes upgrade + IDL + verify PDA through Squads. Durable-nonce blind signing is the Drift vector: use a timelock | [Squads v4](https://github.com/Squads-Protocol/v4) |
| **Verified builds** | `solana-verify` **0.6.1** (12-03). Root `Cargo.toml`: `[workspace.metadata.cli] solana = "4.3.0"`. `solana-verify build --cargo-build-sbf-args="--arch v3"` → deploy → `solana-verify verify-from-repo --program-id <ID> --cargo-build-sbf-args="--arch v3" <repo>` (uploads the verify PDA) → `solana-verify remote submit-job --program-id <ID> --uploader <authority>` (OtterSec API, **mainnet only**). Multisig: `export-pda-tx`. Add `solana-security-txt` | [sbpfv3-programs](https://solana.com/upgrades/sbpfv3-programs), [verified-builds](https://solana.com/developers/docs/programs/verified-builds) |
| ALTs for large CPIs | **Don't.** v0/ALTs are slated for removal (SIMD-0741 accepted). Our biggest tx (alias + pool accounts + Phoenix's 8 fixed + index/buffer tail + Hawkeye) should be about 20–30 accounts, which fits v1 (64). If not, split into two instructions or wait for 96 | [v1 & ALT trade-off](https://solana.com/news/transaction-v1-and-the-alt-trade-off) |
| Tx size | legacy/v0 1,232 B. **v1 4,096 B** (8,192 B accepted) | [versioned-transactions](https://solana.com/docs/core/transactions/versioned-transactions) |
| Priority fee in v1 | v1 states a **total in lamports** in the message config, while v0 states µlamports/CU. Normalize before comparing (Kora) | [larger-transaction-sizes](https://solana.com/upgrades/larger-transaction-sizes) |

---

## 7. Learning path: NEAR-Rust → productive on Solana in one day

### 7.1 Ordered reading (about 6–7 h)

| # | Resource | Time | Why |
|---|---|---|---|
| 1 | solana.com docs Core: [accounts](https://solana.com/docs/core/accounts), PDAs, [CPI execution and privileges](https://solana.com/docs/core/cpi/cpi-execution), [rent](https://solana.com/developers/docs/core/rent), [compute budget](https://solana.com/docs/core/fees/compute-budget), [versioned txs](https://solana.com/docs/core/transactions/versioned-transactions) | 1.5 h | Account model and v1 |
| 2 | **Blueshift "Pinocchio for Dummies"** ([learn.blueshift.gg](https://learn.blueshift.gg/en/courses/pinocchio-for-dummies/pinocchio-101)), 0.9-style API like ours | 1.5 h | Entrypoint, discriminators, `TryFrom` validation, CPI |
| 3 | **Phoenix `/tmp/ref/rise-public`**: `programs/example-program/src/{lib,common,cpi,place_market_order,claim_escrow}.rs`, `trader-onboarder` README, `rust/ix/src/cpi.rs` docs, `rust/litesvm-test` | 1.5 h | This is our program's skeleton |
| 4 | **Blueshift Program Security** course + [solana-dev-skill security.md](https://github.com/solana-foundation/solana-dev-skill/blob/main/skills/solana-dev/references/security.md) Pinocchio section | 1 h | §5 checklist |
| 5 | [solana-foundation/program-examples](https://github.com/solana-foundation/program-examples) `basics/*/pinocchio` (counter, PDA, CPI, close-account, realloc) + `games/gacha/pinocchio` (Codama, tests) | 45 min | Idiomatic snippets |
| 6 | [Anza sBPFv3 guide](https://anza.xyz/blog/migrating-solana-programs-to-sbpfv3) + [direct-mapping page](https://solana.com/upgrades/direct-mapping) | 20 min | 2026 pitfalls |
| 7 | [solana-foundation/solana-dev-skill](https://github.com/solana-foundation/solana-dev-skill) (v2.9.0): install as an agent skill for the coding agents (references: pinocchio, testing, kit, codama, transactions-v1, compatibility-matrix) | 10 min | Keeps the agents on current APIs |
| 8 | Helius Hitchhiker's Guide, as reference | as needed | Depth |

### 7.2 NEAR → Solana mental model (where the bugs come from)

| NEAR | Solana | Bug it causes |
|---|---|---|
| Contract owns its state (`#[near_bindgen] struct` + collections) | Program is **stateless**. State lives in accounts the **caller passes in** | Trusting an account because it was passed in → fake-account and type-cosplay drains. Validate owner, tag, PDA and relations every time |
| `env::predecessor_account_id()` / `signer_account_id()` | `is_signer` flags on account metas. Programs "sign" via PDA seeds | Checking signer without binding it to `user.authority`. Forwarding user signer privileges into a CPI |
| Cross-contract calls are **async promises + callbacks**, non-atomic, with manual rollback in the callback | CPI is **synchronous and atomic**. Any error reverts the whole tx. Max depth 4 | Writing callback-style compensation logic you don't need. Forgetting that the CPI callee sees on-chain data, not your unflushed working copy |
| Reentrancy via callbacks interleaving | Only **self-CPI** reentrancy. Callee may mutate accounts you passed writable | Not re-reading Phoenix state after the CPI |
| `LookupMap<AccountId, User>` inside one contract | **One PDA account per user** (`["user", alias]`), fixed size, rent paid at creation | Unbounded vectors in one account (10 MiB cap, CU-heavy). Resizing under direct mapping |
| Storage staking (NEAR per byte, released on delete) | Rent-exempt deposit (lamports per byte, refunded on close). The rate changed 3× in 2026 | Hard-coding rent. Not refunding on close. Revival of closed accounts |
| Gas (300 Tgas/tx, prepaid) | 1.4 M CU/tx, explicit CU limit, priority fee per CU (v1: totals in the message) | v1 tx with no CU limit = 0 CU → instant fail |
| `u128` yocto amounts, `near_sdk::json_types` | `u64` lamports / token base units (USDC 6 dp), Phoenix lots/ticks | Overflow in price × size in `u64`. Unit mixups (lots vs atoms vs ticks). Use `u128` intermediates + `checked_*` |
| Upgrade = redeploy the contract key, state migration in `#[init(ignore_state)]` | Upgradeable loader authority. Account layout changes need versioned tags + migration ixs | Changing a struct layout and corrupting existing accounts |
| Access keys / function-call keys | No per-method keys. Authority = data field checked in code | Forgetting the authority check on keeper/admin instructions |
| `near-sdk` hides serialization (Borsh/JSON) | Raw `&[u8]` instruction data + discriminator (Borsh is still common) | Mis-ordered accounts. Wrong discriminator. Instruction data length not checked |
| Panics roll back only that receipt | Error = whole tx fails, fee still paid | Assuming partial success across instructions in one tx |

(The NEAR column is my own synthesis from NEAR SDK experience, UNVERIFIED against NEAR docs. The Solana column is sourced above.)

### 7.3 Day-1 build order (proves the risky bits first)
1. Copy `example-program` → `programs/pool`. Run `cargo build-sbf --arch v3`, then `llvm-readelf -h … | grep Flags` = `0x3`. **Go/no-go for Pinocchio 0.9.3.** If it fails, switch to Anchor 1.2.2 + builders (§1.3).
2. Run Phoenix's own tests with `PHOENIX_MAINNET_BPF_PROGRAMS=1 cargo nextest run`.
3. Add the Pool PDA → `RegisterTrader` CPI → deposit (Ember→Phoenix) → market order → Hawkeye margin read, each with a LiteSVM test.
4. Add the ledger accounts and checks (§5), codama `build.rs`, and the TS client. Deploy to devnet, then do the Surfpool mainnet-fork E2E.
