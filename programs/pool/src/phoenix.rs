use phoenix_rise::accounts::trader::Trader;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::PoolError;
use crate::math;
use crate::state::{Account, MAX_MARKETS, Pool};

#[derive(Clone, Copy, Default)]
pub struct PhoenixPosition {
    pub base_lots: i64,
    pub virtual_quote_lots: i64,
    pub funding_snapshot: i64,
}

pub struct PhoenixState {
    pub collateral: i64,
    pub positions: [PhoenixPosition; MAX_MARKETS],
}

#[inline(never)]
pub fn read(
    pool_trader: &AccountInfo,
    pool: &AccountInfo,
    state: &Pool,
) -> Result<PhoenixState, ProgramError> {
    if !pool_trader.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes()) || pool_trader.key() != &state.phoenix_trader
    {
        return Err(PoolError::InvalidAccount.into());
    }
    let data = pool_trader.try_borrow_data()?;
    let trader = Trader::try_from_account_bytes(&data).map_err(|_| PoolError::InvalidAccount)?;
    if &trader.header.authority != pool.key() {
        return Err(PoolError::InvalidAccount.into());
    }
    let mut positions = [PhoenixPosition::default(); MAX_MARKETS];
    for (asset_id, position) in trader.positions() {
        let index = state
            .markets
            .iter()
            .position(|market| market.phoenix_market != [0; 32] && u64::from(market.asset_id) == asset_id)
            .ok_or(PoolError::InvalidAccount)?;
        positions[index] = PhoenixPosition {
            base_lots: position.base_lot_position().as_inner(),
            virtual_quote_lots: position.virtual_quote_lot_position().as_inner(),
            funding_snapshot: position.cumulative_funding_snapshot().as_inner(),
        };
    }
    Ok(PhoenixState {
        collateral: trader.header.trader_state.quote_lot_collateral.as_inner(),
        positions,
    })
}

#[inline(never)]
fn absorb(state: &mut Pool, phoenix: &PhoenixState) -> Result<(), PoolError> {
    let overflow = PoolError::MathOverflow;
    let mut unexplained = i128::from(phoenix.collateral) - i128::from(state.phoenix_collateral);
    for (index, (book, now)) in state.books.iter_mut().zip(phoenix.positions.iter()).enumerate() {
        let settled = -(i128::from(now.funding_snapshot) - i128::from(book.phoenix_funding_snapshot))
            * i128::from(book.phoenix_base_lots);
        unexplained -= settled;
        let insurance = &mut book.insurance;
        if insurance.base_lots != 0 {
            let payment = math::funding_payment(insurance, now.funding_snapshot)?;
            unexplained += i128::from(payment);
        }
        insurance.funding_snapshot = now.funding_snapshot;
        insurance.market_index = index as u8;
        insurance.base_lots = insurance
            .base_lots
            .checked_add(
                now.base_lots
                    .checked_sub(book.phoenix_base_lots)
                    .ok_or(overflow)?,
            )
            .ok_or(overflow)?;
        insurance.virtual_quote_lots = insurance
            .virtual_quote_lots
            .checked_add(
                now.virtual_quote_lots
                    .checked_sub(book.phoenix_virtual_quote_lots)
                    .ok_or(overflow)?,
            )
            .ok_or(overflow)?;
        book.phoenix_base_lots = now.base_lots;
        book.phoenix_virtual_quote_lots = now.virtual_quote_lots;
        book.phoenix_funding_snapshot = now.funding_snapshot;
    }
    let unexplained = i64::try_from(unexplained).map_err(|_| overflow)?;
    state.insurance = state.insurance.checked_add(unexplained).ok_or(overflow)?;
    state.phoenix_collateral = phoenix.collateral;
    if state.insurance < 0 {
        state.paused = 1;
    }
    Ok(())
}

fn record(state: &mut Pool, phoenix: &PhoenixState) {
    state.phoenix_collateral = phoenix.collateral;
    for (book, now) in state.books.iter_mut().zip(phoenix.positions.iter()) {
        book.phoenix_base_lots = now.base_lots;
        book.phoenix_virtual_quote_lots = now.virtual_quote_lots;
        book.phoenix_funding_snapshot = now.funding_snapshot;
    }
}

#[inline(never)]
pub fn sync(pool: &AccountInfo, pool_trader: &AccountInfo) -> Result<Box<Pool>, ProgramError> {
    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    let phoenix = read(pool_trader, pool, state)?;
    absorb(state, &phoenix)?;
    Ok(Box::new(*state))
}

#[inline(never)]
pub fn finish(pool: &AccountInfo, pool_trader: &AccountInfo) -> Result<(), ProgramError> {
    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    let phoenix = read(pool_trader, pool, state)?;
    record(state, &phoenix);
    Ok(())
}
