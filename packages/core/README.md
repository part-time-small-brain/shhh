# @nameless/core

Rules: `AGENTS.md`, privacy rules.

| Export | Does |
|---|---|
| `deriveAlias` | Asks the main wallet to sign a Sign-In-With-Solana message bound to our origin twice, verifies the signature, refuses non-deterministic signers, and returns the alias as a guarded transaction signer only |
| `assertUnlinked`, `guardSigner`, `walletLinks` | Reject any transaction whose message bytes (accounts or instruction data) contain a linked address, and any transaction whose lookup tables it was not given resolved. `walletLinks` covers a wallet and its USDC token account only; other token accounts are not known offline, so top-level programs are limited by the sponsor's allowlist |
| `planFunding` | Splits a rail deposit into round withdrawals per privacy level, with the exact gross to request and when to send each |
