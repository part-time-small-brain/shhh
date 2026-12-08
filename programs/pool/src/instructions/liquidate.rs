use borsh::BorshDeserialize;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::sysvars::{Sysvar, clock::Clock};

use crate::instructions::place_market_order::{OrderAccounts, execute, settle_funding};
use crate::market;
use crate::math;
use crate::state::{Account, Pool, UserAccount};
use crate::{PoolError, checks, phoenix};

#[derive(BorshDeserialize)]
pub struct LiquidateArgs {
    pub market_index: u8,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

const FIXED_ACCOUNTS: usize = 11;

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = LiquidateArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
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
        liquidator,
        liquidator_user,
        user,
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

    checks::signer(liquidator)?;
    checks::program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
    checks::pinned_perp_asset_map(global_config, perp_asset_map)?;
    checks::owned_by_pool_program(pool)?;
    checks::owned_by_pool_program(user)?;
    checks::owned_by_pool_program(liquidator_user)?;
    if user.key() == liquidator_user.key() {
        return Err(ProgramError::InvalidArgument);
    }

    let pool_state = phoenix::sync(pool, pool_trader)?;
    let index = usize::from(args.market_index);
    let config = pool_state.markets.get(index).ok_or(PoolError::MarketDisabled)?;
    if orderbook.key() != &config.phoenix_market {
        return Err(PoolError::InvalidAccount.into());
    }
    let mut user_state = *UserAccount::load(&user.try_borrow_data()?)?;
    let mut liquidator_state = *UserAccount::load(&liquidator_user.try_borrow_data()?)?;
    if &liquidator_state.owner != liquidator.key() {
        return Err(PoolError::Unauthorized.into());
    }

    let slot = Clock::get()?.slot;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let margin = market::margin(&user_state, &pool_state, &markets, slot)?;
    if margin.equity >= margin.maintenance {
        return Err(PoolError::NotLiquidatable.into());
    }
    let market = market::fresh(markets[index], slot)?;
    let slot_index = user_state
        .positions
        .iter()
        .position(|position| position.base_lots != 0 && position.market_index == args.market_index)
        .ok_or(PoolError::NotLiquidatable)?;

    let funding = settle_funding(&mut user_state.positions[slot_index], &market)?;
    let size = user_state.positions[slot_index].base_lots;
    let sell = size > 0;
    let limit = market::bounded_limit(
        &market,
        !sell,
        if sell { 1 } else { u64::MAX },
        u64::from(config.mm_bps / 2),
    );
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
        !sell,
        size.unsigned_abs(),
        limit,
    )?;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let market_after = market::fresh(markets[index], slot)?;
    let funding = funding
        .checked_add(settle_funding(
            &mut user_state.positions[slot_index],
            &market_after,
        )?)
        .ok_or(PoolError::MathOverflow)?;
    let realized = math::apply_fill(
        &mut user_state.positions[slot_index],
        fill.base_lots,
        fill.quote_lots,
    )?;
    let fee = i64::try_from(fill.fee).map_err(|_| PoolError::MathOverflow)?;
    let mut collateral =
        i128::from(user_state.collateral) + i128::from(funding) + i128::from(realized) - i128::from(fee);

    let to_i64 = |value: i128| i64::try_from(value).map_err(|_| PoolError::MathOverflow);
    let held = user_state.collateral;
    user_state.collateral = to_i64(collateral)?;
    let equity = market::margin(&user_state, &pool_state, &markets, slot)?.equity;
    let penalty = math::requirement(i128::from(fill.quote_lots), config.liq_fee_bps);
    let penalty = penalty.min(collateral.min(equity).max(0));
    collateral -= penalty;
    let to_liquidator = penalty / 2;
    let mut to_insurance = penalty - to_liquidator;

    let mut pool_data = pool.try_borrow_mut_data()?;
    let pool_mut = Pool::load_mut(&mut pool_data)?;
    if equity < 0 {
        // left with its owner, the rest of a bankrupt position would be a free bet against the pool
        for position in user_state
            .positions
            .iter_mut()
            .filter(|position| position.base_lots != 0)
        {
            let index = usize::from(position.market_index);
            phoenix::take_over(pool_mut, index, position, &market::fresh(markets[index], slot)?)?;
        }
        to_insurance += equity;
        collateral = 0;
    }
    let user_change = to_i64(collateral)?
        .checked_sub(held)
        .ok_or(PoolError::MathOverflow)?;
    user_state.collateral = to_i64(collateral)?;
    liquidator_state.collateral = liquidator_state
        .collateral
        .checked_add(to_i64(to_liquidator)?)
        .ok_or(PoolError::MathOverflow)?;

    *UserAccount::load_mut(&mut user.try_borrow_mut_data()?)? = user_state;
    *UserAccount::load_mut(&mut liquidator_user.try_borrow_mut_data()?)? = liquidator_state;
    pool_mut.total_collateral = pool_mut
        .total_collateral
        .checked_add(user_change)
        .and_then(|value| value.checked_add(to_i64(to_liquidator).ok()?))
        .ok_or(PoolError::MathOverflow)?;
    pool_mut.insurance = pool_mut
        .insurance
        .checked_add(to_i64(to_insurance)?)
        .ok_or(PoolError::MathOverflow)?;
    if pool_mut.insurance < 0 {
        pool_mut.paused = 1;
    }
    drop(pool_data);
    phoenix::finish(pool, pool_trader, fill.expected(index)?, Some(&markets))
}
