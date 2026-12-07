import { cloak, magicBlock, nimbus, privacyCash, type RailAdapter, type RailId, type RailOwner } from '@shhh/rails'
import { KEY_BASE_PATH, NIMBUS_ASSETS, NIMBUS_GATEWAY_TOKEN, ORIGIN } from './config.ts'

export const RAILS: Record<RailId, RailAdapter> = {
  'privacy-cash': privacyCash,
  cloak,
  nimbus: nimbus({ gatewayToken: NIMBUS_GATEWAY_TOKEN, assetsBaseUrl: NIMBUS_ASSETS }),
  magicblock: magicBlock,
}

type Options = Omit<Parameters<RailAdapter['open']>[1], 'keyBasePath' | 'origin'>

export async function openRail(rail: RailId, owner: RailOwner, options: Options) {
  const adapter = RAILS[rail]
  if (!adapter.hides.link) throw new Error(`${adapter.name} doesn't hide who pays whom, so it can't move funds to or from a private account`)
  return adapter.open(owner, { ...options, keyBasePath: KEY_BASE_PATH, origin: ORIGIN })
}
