use borsh::BorshDeserialize;
use phoenix_rise::ix;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use phoenix_rise::ix::return_data::decode_matching_engine_cpi_response;
use phoenix_rise::ix::types::{OrderFlags, SelfTradeBehavior, Side};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::get_return_data;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::sysvars::{Sysvar, clock::Clock};
use pinocchio::{ProgramResult, seeds};

use crate::market::{self, MarketData};
use crate::math;
use crate::state::{Account, POOL_SEED, Pool, Position, UserAccount};
use crate::{PoolError, checks, phoenix};

#[derive(BorshDeserialize)]
pub struct PlaceMarketOrderArgs {
    pub market_index: u8,
    pub side: u8,
    pub base_lots: u64,
    pub limit_price_ticks: u64,
    pub reduce_only: u8,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

const FIXED_ACCOUNTS: usize = 10;
const MAX_CPI_ACCOUNTS: usize = 16;
// each match costs about 8.4k compute units: more could fail the whole transaction
const MATCH_LIMIT: u64 = 64;

pub struct Fill {
    pub base_lots: i64,
    pub quote_lots: u64,
    pub fee: u64,
}

impl Fill {
    pub fn expected(&self, market: usize) -> Result<phoenix::Expected, PoolError> {
        let quote = i128::from(self.quote_lots) * -i128::from(self.base_lots.signum()) - i128::from(self.fee);
        Ok(phoenix::Expected {
            quote: i64::try_from(quote).map_err(|_| PoolError::MathOverflow)?,
            market,
            base: self.base_lots,
        })
    }
}

pub struct OrderAccounts<'a> {
    pub pool: &'a AccountInfo,
    pub pool_trader: &'a AccountInfo,
    pub phoenix_program: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub orderbook: &'a AccountInfo,
    pub spline_collection: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

#[inline(never)]
pub fn execute(
    accounts: &OrderAccounts,
    pool_bump: u8,
    buy: bool,
    base_lots: u64,
    limit_price_ticks: u64,
) -> Result<Fill, ProgramError> {
    let fees_before = market::taker_fees(accounts.orderbook, accounts.orderbook.key())?;
    let bump_seed = [pool_bump];
    let pool_seeds = seeds!(POOL_SEED, &bump_seed);
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PlaceMarketOrder::MAX_DATA_LEN },
    >::new(accounts.phoenix_program);
    ix::cpi::phoenix::PlaceMarketOrder {
        phoenix_program: accounts.phoenix_program,
        log_authority: accounts.log_authority,
        global_config: accounts.global_config,
        trader: accounts.pool,
        trader_account: accounts.pool_trader,
        perp_asset_map: accounts.perp_asset_map,
        global_trader_index: accounts.global_trader_index,
        active_trader_buffer: accounts.active_trader_buffer,
        orderbook: accounts.orderbook,
        spline_collection: accounts.spline_collection,
    }
    .invoke_signed(
        ix::cpi::phoenix::PlaceMarketOrderArgs {
            side: if buy { Side::Bid } else { Side::Ask },
            price_in_ticks: Some(limit_price_ticks),
            num_base_lots: base_lots,
            num_quote_lots: None,
            min_base_lots_to_fill: 0,
            min_quote_lots_to_fill: 0,
            self_trade_behavior: SelfTradeBehavior::CancelProvide,
            match_limit: Some(MATCH_LIMIT),
            client_order_id: 0,
            last_valid_slot: None,
            order_flags: OrderFlags::None,
            cancel_existing: false,
        },
        &[Signer::from(&pool_seeds)],
        &mut scratch,
    )?;

    let return_data = get_return_data().ok_or(PoolError::SlippageExceeded)?;
    if return_data.program_id() != &PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(PoolError::InvalidAccount.into());
    }
    let response =
        decode_matching_engine_cpi_response(return_data.as_slice()).map_err(|_| PoolError::InvalidAccount)?;
    let filled = response.num_base_lots_in + response.num_base_lots_out;
    if filled == 0 {
        return Err(PoolError::SlippageExceeded.into());
    }
    let fee = market::taker_fees(accounts.orderbook, accounts.orderbook.key())?
        .checked_sub(fees_before)
        .ok_or(PoolError::MathOverflow)?;
    let base = i64::try_from(filled).map_err(|_| PoolError::MathOverflow)?;
    let gross = response.num_quote_lots_in + response.num_quote_lots_out;
    let quote_lots = if buy {
        gross.checked_sub(fee)
    } else {
        gross.checked_add(fee)
    };
    Ok(Fill {
        base_lots: if buy { base } else { -base },
        quote_lots: quote_lots.ok_or(PoolError::MathOverflow)?,
        fee,
    })
}

pub fn position_slot(user: &UserAccount, market_index: u8) -> Result<usize, ProgramError> {
    let open = user
        .positions
        .iter()
        .position(|position| position.base_lots != 0 && position.market_index == market_index);
    open.or_else(|| user.positions.iter().position(|position| position.base_lots == 0))
        .ok_or(PoolError::PositionSlotsFull.into())
}

pub fn settle_funding(position: &mut Position, market: &MarketData) -> Result<i64, ProgramError> {
    let payment = if position.base_lots == 0 {
        0
    } else {
        math::funding_payment(position, market.cumulative_funding)?
    };
    position.funding_snapshot = market.cumulative_funding;
    Ok(payment)
}

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args =
        PlaceMarketOrderArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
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
        alias,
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

    checks::signer(alias)?;
    checks::program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
    checks::pinned_perp_asset_map(global_config, perp_asset_map)?;
    checks::owned_by_pool_program(pool)?;
    checks::owned_by_pool_program(user)?;
    if args.side > 1 || args.base_lots == 0 || args.reduce_only > 1 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let buy = args.side == 0;
    let reduce_only = args.reduce_only == 1;
    let index = usize::from(args.market_index);

    let pool_state = phoenix::sync(pool, pool_trader)?;
    let config = pool_state.markets.get(index).ok_or(PoolError::MarketDisabled)?;
    if orderbook.key() != &config.phoenix_market {
        return Err(PoolError::InvalidAccount.into());
    }
    if !reduce_only && (config.enabled == 0 || pool_state.paused != 0) {
        return Err(if pool_state.paused != 0 {
            PoolError::Paused
        } else {
            PoolError::MarketDisabled
        }
        .into());
    }
    let mut user_state = *UserAccount::load(&user.try_borrow_data()?)?;
    if &user_state.owner != alias.key() {
        return Err(PoolError::Unauthorized.into());
    }

    let slot = Clock::get()?.slot;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let market = market::fresh(markets[index], slot)?;
    let slot_index = position_slot(&user_state, args.market_index)?;
    user_state.positions[slot_index].market_index = args.market_index;
    let before = user_state.positions[slot_index].base_lots;
    if reduce_only && (before == 0 || (before > 0) == buy || args.base_lots > before.unsigned_abs()) {
        return Err(ProgramError::InvalidArgument);
    }
    let funding = settle_funding(&mut user_state.positions[slot_index], &market)?;
    user_state.collateral = user_state
        .collateral
        .checked_add(funding)
        .ok_or(PoolError::MathOverflow)?;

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
        args.base_lots,
        market::bounded_limit(&market, buy, args.limit_price_ticks, market::PRICE_BAND_BPS),
    )?;
    let markets = market::read_markets(perp_asset_map, &pool_state)?;
    let market_after = market::fresh(markets[index], slot)?;
    let late_funding = settle_funding(&mut user_state.positions[slot_index], &market_after)?;
    let funding = funding.checked_add(late_funding).ok_or(PoolError::MathOverflow)?;
    user_state.collateral = user_state
        .collateral
        .checked_add(late_funding)
        .ok_or(PoolError::MathOverflow)?;
    let position = &mut user_state.positions[slot_index];
    let realized = math::apply_fill(position, fill.base_lots, fill.quote_lots)?;
    let increases_risk = position.base_lots.unsigned_abs() > before.unsigned_abs()
        || (before != 0 && position.base_lots.signum() == -before.signum());
    let fee = i64::try_from(fill.fee).map_err(|_| PoolError::MathOverflow)?;
    let protocol_fee = math::requirement(i128::from(fill.quote_lots), pool_state.fee_bps)
        .checked_add(i128::from(pool_state.order_fee))
        .and_then(|fee| i64::try_from(fee).ok())
        .ok_or(PoolError::MathOverflow)?;
    let trade = realized
        .checked_sub(fee)
        .and_then(|value| value.checked_sub(protocol_fee))
        .ok_or(PoolError::MathOverflow)?;
    user_state.collateral = user_state
        .collateral
        .checked_add(trade)
        .ok_or(PoolError::MathOverflow)?;
    let change = funding.checked_add(trade).ok_or(PoolError::MathOverflow)?;

    let margin = market::margin(&user_state, &pool_state, &markets, slot)?;
    if margin.equity < 0 || (increases_risk && margin.equity < margin.initial) {
        return Err(PoolError::InsufficientMargin.into());
    }

    *UserAccount::load_mut(&mut user.try_borrow_mut_data()?)? = user_state;
    let mut pool_data = pool.try_borrow_mut_data()?;
    let pool_mut = Pool::load_mut(&mut pool_data)?;
    pool_mut.total_collateral = pool_mut
        .total_collateral
        .checked_add(change)
        .ok_or(PoolError::MathOverflow)?;
    pool_mut.protocol_fees = pool_mut
        .protocol_fees
        .checked_add(protocol_fee)
        .ok_or(PoolError::MathOverflow)?;
    drop(pool_data);
    phoenix::finish(pool, pool_trader, fill.expected(index)?, Some(&markets))
}
