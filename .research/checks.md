# Checks

Things the design assumes but nobody has proven yet. A human runs every mainnet check (agents never sign or spend). Fill in Result and Date; change the design when a check fails.

No devnet exists for Privacy Cash, Cloak or Umbra, so rail checks use small mainnet amounts.

## Access (send on D0)

| # | Ask | Where | Unblocks | Result | Date |
|---|---|---|---|---|---|
| A1 | DFlow production API key, mention World routing, sponsor, platform fee | https://forms.gle/eX3cghbMF8VBB9qa9 (needs Google login), else hello@dflow.net or https://t.me/+GubbVyulzDFjZTkx | World trades | form: access denied on work account; retry personal Gmail or email | 2026-12-04 |
| A2 | World Interface Provider API access | https://forms.gle/zxPQooAU2DGUjYtT6 | World catalog, gasless `/order` (would make DFlow optional) | requested, waiting | 2026-12-04 |
| A3 | Umbra/Nimbus mainnet gateway token | dev@umbraprivacy.com | Umbra rail | | |
| A5 | Helius: early access to an anonymous Custom Ring for the hackathon, and confirm local proving path. Ask the Helius hackathon contact on Telegram (see the hackathon page) | Telegram | Rings as a full unlinking rail | | |
| A4 | Demo location outside World's and Phoenix's geoblocks (World blocks India; Phoenix blocks US/CA/UK) | team | live demo | | |

## Rails

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| R1 | Privacy Cash: deposit 2 USDC from W, `withdrawSPL({recipient: freshAlias})` in the browser | alias holds USDC, alias never signed or paid, W absent from the withdraw tx | ~0.4 USDC | | |
| R2 | Privacy Cash: browser proof time and deposit→spendable lag | numbers recorded | 0 | | |
| R3 | Privacy Cash: can the alias deposit (exit path) with an external fee payer | deposit lands with Kora as fee payer, or we learn the alias needs SOL | ~0.01 SOL | | |
| R4 | Privacy Cash: does the relayer create the alias's USDC ATA | alias ATA created without alias SOL | 0 | | |
| R5 | Cloak: `shield` 1 USDC, `withdraw({to: freshAlias})` | same as R1 | ~0.45 USDC | | |
| R6 | Cloak: exit-path deposit fee payer | same as R3 | ~0.01 SOL | | |
| R7 | Umbra: open session with gateway token, deposit, relayed withdraw to fresh address | same as R1 | small | | |
| R8 | Privacy Cash: can Merkle proofs be built without asking the indexer for a specific note | yes/no recorded | 0 | | |

## Helius Privacy Rings

Devnet and localnet exist (`zolana dev start`), so H1-H3 and H5 cost nothing.

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| H1 | Devnet: alias registers in the User Registry with sponsor as fee payer, deposits USDC, private-transfers to a second registered address, withdraws to public | balances right, alias holds 0 SOL, explorer shows no amount on the private transfer | 0 | | |
| H2 | Browser local proving with `privacy-ring-web-sdk`: proof time per transfer and withdraw | time recorded; decide local vs Helius prover | 0 | | |
| H3 | Kora co-signs Rings txs (Solana Privacy Program `ring1GaLC…` on the allowlist) | signed and landed | 0 | | |
| H4 | Mainnet: H1 with 2 USDC | same as H1 | ~0.01 SOL | | |
| H5 | Enhanced Transactions API: count Privacy Cash / Cloak pool deposits per token and amount bucket over 30 days within the free plan | counts match an RPC sample | 0 | | |

## Phoenix

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| P1 | Register a zero-SOL alias with `txFeePayer: relayer`, `maxPositions: 32` | trader account exists, alias holds 0 SOL | ~0.0084 SOL | | |
| P2 | Deposit USDC with `feePayer: relayer`, alias as the only other signer | margin credited | ~0.0015 SOL | | |
| P3 | Market order with Flight builder code, Kora as fee payer | fill, builder fee visible | taker 3.5 bps | | |
| P4 | Withdraw to alias ATA | USDC back on alias | 0.50 USDC | | |
| P5 | Does rent return to the sponsor on account close | yes/no recorded | 0 | | |
| P6 | Flight max builder bps, onboarding rate limits per builder/IP | numbers recorded | 0 | | |

## World (after A1 or A2)

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| W1 | Market discovery: `getProgramAccounts(prediCt, {dataSize: 320})` plus titles from `m.world.xyz/<mint>` | open, initialized markets listed with titles | 0 | | |
| W2 | DFlow `/order` USDC→YES with `sponsor=relayer`, `platformFeeScale` | alias holds outcome tokens, alias holds 0 SOL | ~$2 | | |
| W3 | Does `sponsor` also pay the user-settings PDA (0.00122 SOL) | yes/no recorded | 0 | | |
| W4 | Exit: outcome→USDC via `/order`, `destinationWallet` set | USDC lands at destination | spread | | |
| W5 | Will Kora co-sign a DFlow-built tx as sponsor, or do we need a custom signer | decision recorded | 0 | | |

## Kora

| # | Check | Pass when | Cost | Result | Date |
|---|---|---|---|---|---|
| K1 | Self-host Kora v3 with allowlist: Phoenix, Ember, Flight, Token, Token-2022, ATA, System, ComputeBudget | signs P1-P4, rejects a tx to a program outside the list | 0 | | |
| K2 | `max_allowed_lamports` covers Phoenix registration, blocks larger | cap enforced | 0 | | |

## Privacy (before demo)

| # | Check | Pass when | Result | Date |
|---|---|---|---|---|
| G1 | Explorer review of a full round trip: W never appears in any alias tx (payer, signer, refund, bundle) | none found | | |
| G2 | Alias RPC traffic uses a different endpoint/key than W | confirmed in network tab | | |
| G3 | Web app loads zero third-party scripts | confirmed in network tab | | |
| G4 | Exit to W is red-blocked in the UI | blocked | | |
