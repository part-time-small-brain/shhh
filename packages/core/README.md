# @nameless/core

Rules: `AGENTS.md`, privacy rules.

| Export | Does |
|---|---|
| `deriveAlias`, `signDeterministic` | `signDeterministic` asks a wallet to sign a message twice, verifies the signature and refuses non-deterministic signers (anything keyed off a signature must be re-derivable). `deriveAlias` uses it on a Sign-In-With-Solana message naming our origin, and returns the alias as a guarded transaction signer plus a `signMessage` that only signs UTF-8 Sign-In-With-Solana text for our origin's host whose account line is the alias (rail note keys for the exit). The origin in the message is text: a phishing page can put ours in it. The real protection is the wallet's SIWS domain check, which only some wallets do. No passphrase salt (decided 2026-12-04: one more secret to lose for a hackathon user) |
| `assertUnlinked`, `guardSigner`, `walletLinks` | Reject any transaction whose message bytes (accounts or instruction data) contain a linked address, and any transaction whose lookup tables it was not given resolved (`packages/rails` only accepts the rail's own table; `guardSigner` takes an optional resolver for them, `deriveAlias` passes it through). The guarded signer checks and signs its own copy of the bytes. `walletLinks` covers a wallet and its USDC token account only: a transfer to another token account W owns (wSOL, Token-2022, a non-ATA account) is not caught here, so exit destinations need an owner lookup in the app. The alias path never uses Jito bundles, so the guard does not check bundles |
| `planFunding`, `grossFor` | Splits a rail deposit into round withdrawals per privacy level with when to send each. Compute each chunk's gross with `grossFor` from the rail's terms at send time, since rail fees move between chunks |
