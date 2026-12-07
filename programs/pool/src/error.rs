use pinocchio::program_error::ProgramError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum PoolError {
    Paused = 6000,
    CapExceeded = 6001,
    InsufficientMargin = 6002,
    NotLiquidatable = 6003,
    PhoenixWithdrawQueued = 6004,
    MarketDisabled = 6005,
    StaleMark = 6006,
    SlippageExceeded = 6007,
    InvalidAccount = 6008,
    Unauthorized = 6009,
    MathOverflow = 6010,
    PositionSlotsFull = 6011,
    PhoenixDepositCooldown = 6012,
    AmountBelowFee = 6013,
    AccountNotEmpty = 6014,
}

impl From<PoolError> for ProgramError {
    fn from(error: PoolError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
