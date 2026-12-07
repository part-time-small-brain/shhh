export const POOL_ERRORS = {
  6000: 'Paused',
  6001: 'CapExceeded',
  6002: 'InsufficientMargin',
  6003: 'NotLiquidatable',
  6004: 'PhoenixWithdrawQueued',
  6005: 'MarketDisabled',
  6006: 'StaleMark',
  6007: 'SlippageExceeded',
  6008: 'InvalidAccount',
  6009: 'Unauthorized',
  6010: 'MathOverflow',
  6011: 'PositionSlotsFull',
  6012: 'PhoenixDepositCooldown',
  6013: 'AmountBelowFee',
  6014: 'AccountNotEmpty',
} as const

export * from './accounts.ts'
export * from './instructions.ts'
export * from './market.ts'
export * from './phoenix.ts'
export * from './transaction.ts'
export * from './world.ts'
