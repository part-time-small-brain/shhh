import { type Address, address } from '@solana/kit'

export type RailId = 'privacy-cash' | 'cloak' | 'nimbus' | 'magicblock'

export type RailTables = { lookupTables: readonly Address[]; lookupTableAuthority?: Address }

export const RAIL_META: Record<RailId, { name: string; programs: readonly [Address, ...Address[]] } & RailTables> = {
  'privacy-cash': {
    name: 'Privacy Cash',
    programs: [address('9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD')],
    lookupTables: [address('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe')],
  },
  cloak: {
    name: 'Cloak',
    programs: [address('zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW')],
    lookupTables: [address('329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz'), address('DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A')],
    // Cloak's relay owns its lookup tables and moves to a new supplemental one as each fills up
    lookupTableAuthority: address('5nNamRwUKNUCK272DkjaMWtghCBLwFSaGiLU5oCdwYJr'),
  },
  nimbus: {
    name: 'Nimbus',
    programs: [address('nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK')],
    lookupTables: [],
  },
  magicblock: {
    name: 'MagicBlock',
    programs: [address('SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2'), address('DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh')],
    lookupTables: [address('54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB')],
  },
}
