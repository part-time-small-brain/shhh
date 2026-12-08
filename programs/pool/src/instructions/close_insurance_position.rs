use borsh::BorshDeserialize;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::sysvars::{Sysvar, clock::Clock};

use crate::instructions::place_market_order::{OrderAccounts, execute, settle_funding};
use crate::state::{Account, Pool};
use crate::{PoolError, checks, market, math, phoenix};

#[derive(BorshDeserialize)]
pub struct CloseInsuranceArgs {
    pub market_index: u8,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

const FIXED_ACCOUNTS: usize = 9;
pub const CLOSE_BAND_BPS: u64 = 100;

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = CloseInsuranceArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    if accounts.len() < FIXED_ACCOUNTS {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (global_trader_index, active_trader_buffer) = checks::dynamic_tail(
        accounts,
        FIXED_ACCOUNTS,
        args.global_trader_index_count,
        args.active_trader_buffer_count,
    )?;
    let [
        caller,
        pool,
        pool_trader,
        phoenix_program,
        log_authority,
        global_config,
        perp_asset_map,
        orderbook,
        spline_collection,
    ] = &accounts[..FIXED_ACCOUNTS]
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(caller)?;
    checks::program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
    checks::pinned_perp_asset_map(global_config, perp_asset_map)?;
    checks::owned_by_pool_program(pool)?;

    let pool_state = phoenix::sync(pool, pool_trader)?;
    let index = usize::from(args.market_index);
    let config = pool_state.markets.get(index).ok_or(PoolError::MarketDisabled)?;
    if orderbook.key() != &config.phoenix_market {
        return Err(PoolError::InvalidAccount.into());
    }
    let mut insurance = pool_state.books[index].insurance;
    if insurance.base_lots == 0 {
        return Err(ProgramError::InvalidArgument);
    }
    let slot = Clock::get()?.slot;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let market = market::fresh(markets[index], slot)?;
    let mut funding = settle_funding(&mut insurance, &market)?;
    let buy = insurance.base_lots < 0;
    let fill = execute(
        &OrderAccounts {
            pool,
            pool_trader,
            phoenix_program,
            log_authority,
            global_config,
            perp_asset_map,
            orderbook,
            spline_collection,
            global_trader_index,
            active_trader_buffer,
        },
        pool_state.bump,
        buy,
        insurance.base_lots.unsigned_abs(),
        market::bounded_limit(&market, buy, if buy { u64::MAX } else { 1 }, CLOSE_BAND_BPS),
    )?;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let market_after = market::fresh(markets[index], slot)?;
    funding = funding
        .checked_add(settle_funding(&mut insurance, &market_after)?)
        .ok_or(PoolError::MathOverflow)?;
    let realized = math::apply_fill(&mut insurance, fill.base_lots, fill.quote_lots)?;
    let fee = i64::try_from(fill.fee).map_err(|_| PoolError::MathOverflow)?;

    let mut data = pool.try_borrow_mut_data()?;
    let state = Pool::load_mut(&mut data)?;
    state.books[index].insurance = insurance;
    state.insurance = state
        .insurance
        .checked_add(realized)
        .and_then(|value| value.checked_add(funding))
        .and_then(|value| value.checked_sub(fee))
        .ok_or(PoolError::MathOverflow)?;
    if state.insurance < 0 {
        state.paused = 1;
    }
    phoenix::mark_insurance(state, index, &market_after)?;
    drop(data);
    phoenix::finish(pool, pool_trader, fill.expected(index)?, Some(&markets))
}
