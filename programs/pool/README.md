# pool

The pool program: one UserAccount per alias, deposits and withdrawals through Ember to the pool's Phoenix account, market orders by CPI signed with the Pool PDA, margin, fees, funding, liquidation, insurance. Interface (frozen): `.research/plan.md`. How to write it: `.research/solana-programs.md`. Every instruction returns `InvalidInstructionData` until implemented.
