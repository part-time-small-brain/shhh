import { cloak, magicBlock, nimbus, privacyCash, type RailAdapter, type RailId } from '@nameless/rails'
import { NIMBUS_ASSETS, NIMBUS_GATEWAY_TOKEN } from './config.ts'

export const RAILS: Record<RailId, RailAdapter> = {
  'privacy-cash': privacyCash,
  cloak,
  nimbus: nimbus({ gatewayToken: NIMBUS_GATEWAY_TOKEN, assetsBaseUrl: NIMBUS_ASSETS }),
  magicblock: magicBlock,
}
