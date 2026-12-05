import { CLOAK_PROGRAM_ID } from '@cloak.dev/sdk'
import { expect, it } from 'vitest'
import { RAIL_META } from './meta.ts'

it("names the program Cloak's SDK deposits into", () => {
  expect(RAIL_META.cloak.programs).toContain(CLOAK_PROGRAM_ID)
})
