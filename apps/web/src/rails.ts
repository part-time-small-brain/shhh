import { cloak, magicBlock, nimbus, privacyCash, type RailAdapter, type RailId, type RailOwner } from '@nameless/rails'
import { KEY_BASE_PATH, NIMBUS_ASSETS, NIMBUS_GATEWAY_TOKEN, ORIGIN } from './config.ts'

export const RAILS: Record<RailId, RailAdapter> = {
  'privacy-cash': privacyCash,
  cloak,
  nimbus: nimbus({ gatewayToken: NIMBUS_GATEWAY_TOKEN, assetsBaseUrl: NIMBUS_ASSETS }),
  magicblock: magicBlock,
}

type Options = Omit<Parameters<RailAdapter['open']>[1], 'keyBasePath' | 'origin'>

export const openRail = (rail: RailId, owner: RailOwner, options: Options) =>
  RAILS[rail].open(owner, { ...options, keyBasePath: KEY_BASE_PATH, origin: ORIGIN })
