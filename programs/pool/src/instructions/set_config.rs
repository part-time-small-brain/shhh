use borsh::BorshDeserialize;
use phoenix_rise::accounts::orderbook::Orderbook;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::state::{Account, MarketConfig, Pool};
use crate::{PoolError, checks};

pub const MIN_MM_BPS: u16 = 500;
pub const MAX_MM_BPS: u16 = 1_500;
pub const MAX_LIQ_FEE_BPS: u16 = 100;
pub const MAX_PROTOCOL_FEE_BPS: u16 = 10;
pub const MAX_FLAT_FEE: u64 = 50_000;

#[derive(BorshDeserialize)]
pub enum ConfigChange {
    Caps {
        user_cap: u64,
        pool_cap: u64,
    },
    Paused {
        paused: u8,
    },
    AddMarket {
        index: u8,
        symbol: [u8; 8],
        im_bps: u16,
        mm_bps: u16,
        liq_fee_bps: u16,
    },
    DisableMarket {
        index: u8,
    },
    ProtocolFee {
        fee_bps: u16,
    },
    Admin,
    Fees {
        deposit_fee: u64,
        withdraw_fee: u64,
        order_fee: u64,
        charge_rent: u8,
    },
    RentReceiver {
        receiver: [u8; 32],
    },
}

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let (admin, pool, rest) = match accounts {
        [admin, pool, rest @ ..] => (admin, pool, rest),
        _ => return Err(ProgramError::NotEnoughAccountKeys),
    };
    checks::signer(admin)?;
    checks::owned_by_pool_program(pool)?;
    let change = ConfigChange::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;

    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    if &state.admin != admin.key() {
        return Err(PoolError::Unauthorized.into());
    }
    match change {
        ConfigChange::Caps { user_cap, pool_cap } => {
            state.user_cap = user_cap;
            state.pool_cap = pool_cap;
        }
        ConfigChange::Paused { paused } => {
            if paused > 1 || (paused == 0 && state.insurance < 0) {
                return Err(ProgramError::InvalidArgument);
            }
            state.paused = paused;
        }
        ConfigChange::AddMarket {
            index,
            symbol,
            im_bps,
            mm_bps,
            liq_fee_bps,
        } => {
            let [orderbook] = rest else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            if !(MIN_MM_BPS..=MAX_MM_BPS).contains(&mm_bps)
                || u32::from(im_bps) < 2 * u32::from(mm_bps)
                || im_bps > 10_000
                || liq_fee_bps > MAX_LIQ_FEE_BPS
            {
                return Err(ProgramError::InvalidArgument);
            }
            if state.markets.iter().any(|m| &m.phoenix_market == orderbook.key()) {
                return Err(ProgramError::InvalidArgument);
            }
            let index = usize::from(index);
            if state
                .markets
                .get(index)
                .ok_or(ProgramError::InvalidArgument)?
                .phoenix_market
                != [0; 32]
            {
                return Err(ProgramError::InvalidArgument);
            }
            if !orderbook.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes()) {
                return Err(PoolError::InvalidAccount.into());
            }
            let data = orderbook.try_borrow_data()?;
            let header = Orderbook::try_from_account_bytes(&data)
                .map_err(|_| PoolError::InvalidAccount)?
                .header;
            if state
                .markets
                .iter()
                .any(|m| m.phoenix_market != [0; 32] && m.asset_id == header.asset_id)
            {
                return Err(PoolError::InvalidAccount.into());
            }
            let slot = &mut state.markets[index];
            *slot = MarketConfig {
                symbol,
                phoenix_market: *orderbook.key(),
                asset_id: header.asset_id,
                tick_size: header.tick_size_in_quote_lots_per_base_lot.as_inner(),
                im_bps,
                mm_bps,
                liq_fee_bps,
                enabled: 1,
                ..*slot
            };
        }
        ConfigChange::DisableMarket { index } => {
            state
                .markets
                .get_mut(usize::from(index))
                .ok_or(ProgramError::InvalidArgument)?
                .enabled = 0;
        }
        ConfigChange::ProtocolFee { fee_bps } => {
            if fee_bps > MAX_PROTOCOL_FEE_BPS {
                return Err(ProgramError::InvalidArgument);
            }
            state.fee_bps = fee_bps;
        }
        ConfigChange::Admin => {
            let [new_admin] = rest else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            checks::signer(new_admin)?;
            state.admin = *new_admin.key();
        }
        ConfigChange::Fees {
            deposit_fee,
            withdraw_fee,
            order_fee,
            charge_rent,
        } => {
            if [deposit_fee, withdraw_fee, order_fee]
                .iter()
                .any(|fee| *fee > MAX_FLAT_FEE)
                || charge_rent > 1
            {
                return Err(ProgramError::InvalidArgument);
            }
            state.deposit_fee = deposit_fee;
            state.withdraw_fee = withdraw_fee;
            state.order_fee = order_fee;
            state.charge_rent = charge_rent;
        }
        ConfigChange::RentReceiver { receiver } => {
            if receiver == [0; 32] {
                return Err(ProgramError::InvalidArgument);
            }
            state.rent_receiver = receiver;
        }
    }
    Ok(())
}
