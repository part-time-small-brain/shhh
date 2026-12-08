use phoenix_rise::accounts::trader::Trader;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::PoolError;
use crate::market::MarketData;
use crate::math;
use crate::state::{Account, MAX_MARKETS, MarketBook, Pool, Position};

#[derive(Clone, Copy, Default)]
pub struct PhoenixPosition {
    pub open: bool,
    pub base_lots: i64,
    pub virtual_quote_lots: i64,
    pub funding_snapshot: i64,
}

pub struct PhoenixState {
    pub collateral: i64,
    pub max_positions: u32,
    pub positions: [PhoenixPosition; MAX_MARKETS],
}

pub struct Expected {
    pub quote: i64,
    pub market: usize,
    pub base: i64,
}

impl Expected {
    pub const fn money(quote: i64) -> Self {
        Self {
            quote,
            market: MAX_MARKETS,
            base: 0,
        }
    }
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
            open: true,
            base_lots: position.base_lot_position().as_inner(),
            virtual_quote_lots: position.virtual_quote_lot_position().as_inner(),
            funding_snapshot: position.cumulative_funding_snapshot().as_inner(),
        };
    }
    Ok(PhoenixState {
        collateral: trader.header.trader_state.quote_lot_collateral.as_inner(),
        max_positions: trader.header.max_positions,
        positions,
    })
}

fn snapshot(book: &MarketBook, now: &PhoenixPosition, market: Option<MarketData>) -> Result<i64, PoolError> {
    if now.open || book.phoenix_base_lots == 0 {
        return Ok(if now.open {
            now.funding_snapshot
        } else {
            book.phoenix_funding_snapshot
        });
    }
    Ok(market.ok_or(PoolError::InvalidAccount)?.cumulative_funding)
}

fn settled(book: &MarketBook, snapshot: i64) -> i128 {
    -(i128::from(snapshot) - i128::from(book.phoenix_funding_snapshot)) * i128::from(book.phoenix_base_lots)
}

fn store(book: &mut MarketBook, now: &PhoenixPosition, snapshot: i64) {
    book.phoenix_base_lots = now.base_lots;
    book.phoenix_virtual_quote_lots = now.virtual_quote_lots;
    book.phoenix_funding_snapshot = snapshot;
}

fn add_insurance(state: &mut Pool, amount: i128) -> Result<(), PoolError> {
    let amount = i64::try_from(amount).map_err(|_| PoolError::MathOverflow)?;
    state.insurance = state
        .insurance
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    if state.insurance < 0 {
        state.paused = 1;
    }
    Ok(())
}

fn flush_insurance(state: &mut Pool, index: usize) -> Result<(), PoolError> {
    let insurance = &mut state.books[index].insurance;
    if insurance.base_lots != 0 || insurance.virtual_quote_lots == 0 {
        return Ok(());
    }
    let value = insurance.virtual_quote_lots;
    insurance.virtual_quote_lots = 0;
    add_insurance(state, i128::from(value))
}

// values insurance's position at the mark, so a loss on it counts at once
pub fn mark_insurance(state: &mut Pool, index: usize, market: &MarketData) -> Result<(), PoolError> {
    let insurance = &mut state.books[index].insurance;
    let gain = if insurance.base_lots == 0 {
        i128::from(insurance.virtual_quote_lots)
    } else {
        math::unrealized_pnl(insurance, market.mark)
            + i128::from(math::funding_payment(insurance, market.cumulative_funding)?)
    };
    insurance.virtual_quote_lots = math::entry_quote(insurance.base_lots, market.mark)?;
    insurance.funding_snapshot = market.cumulative_funding;
    add_insurance(state, gain)
}

pub fn take_over(
    state: &mut Pool,
    index: usize,
    position: &mut Position,
    market: &MarketData,
) -> Result<(), PoolError> {
    mark_insurance(state, index, market)?;
    let insurance = &mut state.books[index].insurance;
    insurance.market_index = position.market_index;
    insurance.base_lots = insurance
        .base_lots
        .checked_add(position.base_lots)
        .ok_or(PoolError::MathOverflow)?;
    insurance.virtual_quote_lots = math::entry_quote(insurance.base_lots, market.mark)?;
    position.base_lots = 0;
    position.virtual_quote_lots = 0;
    Ok(())
}

fn absorb(state: &mut Pool, phoenix: &PhoenixState) -> Result<(), PoolError> {
    let overflow = PoolError::MathOverflow;
    let mut unexplained = i128::from(phoenix.collateral) - i128::from(state.phoenix_collateral);
    for index in 0..MAX_MARKETS {
        let now = &phoenix.positions[index];
        let book = &mut state.books[index];
        let snapshot = snapshot(book, now, None).unwrap_or(book.phoenix_funding_snapshot);
        unexplained -= settled(book, snapshot);
        let insurance = &mut book.insurance;
        if insurance.base_lots != 0 {
            unexplained += i128::from(math::funding_payment(insurance, snapshot)?);
        }
        insurance.funding_snapshot = snapshot;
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
        store(book, now, snapshot);
        flush_insurance(state, index)?;
    }
    state.phoenix_collateral = phoenix.collateral;
    add_insurance(state, unexplained)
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
pub fn start(pool: &AccountInfo, pool_trader: &AccountInfo) -> Result<(), ProgramError> {
    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    let phoenix = read(pool_trader, pool, state)?;
    if phoenix.max_positions < MAX_MARKETS as u32 {
        return Err(PoolError::InvalidAccount.into());
    }
    state.phoenix_collateral = phoenix.collateral;
    for (book, now) in state.books.iter_mut().zip(phoenix.positions.iter()) {
        store(book, now, now.funding_snapshot);
    }
    Ok(())
}

#[inline(never)]
pub fn finish(
    pool: &AccountInfo,
    pool_trader: &AccountInfo,
    expected: Expected,
    markets: Option<&[Option<MarketData>; MAX_MARKETS]>,
) -> Result<(), ProgramError> {
    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    let phoenix = read(pool_trader, pool, state)?;
    let mut residual =
        i128::from(phoenix.collateral) - i128::from(state.phoenix_collateral) - i128::from(expected.quote);
    for index in 0..MAX_MARKETS {
        let now = &phoenix.positions[index];
        let book = &mut state.books[index];
        let snapshot = snapshot(book, now, markets.and_then(|markets| markets[index]))?;
        residual -= settled(book, snapshot);
        residual += i128::from(now.virtual_quote_lots) - i128::from(book.phoenix_virtual_quote_lots);
        let expected_base = if index == expected.market {
            expected.base
        } else {
            0
        };
        if i128::from(now.base_lots) - i128::from(book.phoenix_base_lots) != i128::from(expected_base) {
            return Err(PoolError::InvalidAccount.into());
        }
        store(book, now, snapshot);
    }
    state.phoenix_collateral = phoenix.collateral;
    add_insurance(state, residual)?;
    Ok(())
}
