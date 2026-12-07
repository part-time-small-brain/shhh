use phoenix_rise::accounts::orderbook::OrderbookHeader;
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::PoolError;
use crate::math::{self, requirement};
use crate::state::{MAX_MARKETS, Pool, UserAccount};

pub const MAX_MARK_AGE_SLOTS: u64 = 150;
pub const PRICE_BAND_BPS: u64 = 500;
const SOL: &str = "SOL";

const _: () = assert!(PRICE_BAND_BPS <= crate::instructions::set_config::MIN_MM_BPS as u64);

pub fn bounded_limit(market: &MarketData, buy: bool, requested: u64, band_bps: u64) -> u64 {
    let band = (u128::from(market.mark_ticks) * u128::from(band_bps) / 10_000) as u64;
    if buy {
        requested.min(market.mark_ticks.saturating_add(band))
    } else {
        requested.max(market.mark_ticks.saturating_sub(band).max(1))
    }
}

#[derive(Clone, Copy)]
pub struct MarketData {
    pub mark: i64,
    pub mark_ticks: u64,
    pub mark_slot: u64,
    pub cumulative_funding: i64,
}

pub struct Margin {
    pub equity: i128,
    pub initial: i128,
    pub maintenance: i128,
}

fn phoenix_owned(account: &AccountInfo) -> Result<(), ProgramError> {
    if !account.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes()) {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(())
}

#[inline(never)]
pub fn read_markets(
    perp_asset_map: &AccountInfo,
    pool: &Pool,
) -> Result<[Option<MarketData>; MAX_MARKETS], ProgramError> {
    phoenix_owned(perp_asset_map)?;
    let data = perp_asset_map.try_borrow_data()?;
    let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| PoolError::InvalidAccount)?;
    let mut markets = [None; MAX_MARKETS];
    for entry in map.iter() {
        let Ok(entry) = entry else {
            continue;
        };
        let metadata = entry.metadata;
        let params = metadata.static_market_params();
        for (index, config) in pool.markets.iter().enumerate() {
            if config.phoenix_market != params.market_account {
                continue;
            }
            let price = metadata.oracle_price().mark_price.price;
            let mark = i128::from(price.ticks.as_inner()) * i128::from(params.tick_size.as_inner());
            markets[index] = Some(MarketData {
                mark: i64::try_from(mark).map_err(|_| PoolError::MathOverflow)?,
                mark_ticks: price.ticks.as_inner(),
                mark_slot: price.slot,
                cumulative_funding: metadata.funding_accumulator().cumulative_funding_rate.as_inner(),
            });
        }
    }
    Ok(markets)
}

pub fn fresh(market: Option<MarketData>, slot: u64) -> Result<MarketData, ProgramError> {
    let market = market.ok_or(PoolError::MarketDisabled)?;
    if market.mark_ticks == 0 {
        return Err(PoolError::StaleMark.into());
    }
    if slot.saturating_sub(market.mark_slot) > MAX_MARK_AGE_SLOTS {
        return Err(PoolError::StaleMark.into());
    }
    Ok(market)
}

#[inline(never)]
pub fn margin(
    user: &UserAccount,
    pool: &Pool,
    markets: &[Option<MarketData>; MAX_MARKETS],
    slot: u64,
) -> Result<Margin, ProgramError> {
    let mut result = Margin {
        equity: i128::from(user.collateral),
        initial: 0,
        maintenance: 0,
    };
    for position in user.positions.iter().filter(|position| position.base_lots != 0) {
        let index = usize::from(position.market_index);
        let config = pool.markets.get(index).ok_or(PoolError::InvalidAccount)?;
        let market = fresh(markets[index], slot)?;
        let notional = math::notional(position, market.mark);
        result.equity += math::unrealized_pnl(position, market.mark);
        result.equity += i128::from(math::funding_payment(position, market.cumulative_funding)?);
        result.initial += requirement(notional, config.im_bps);
        result.maintenance += requirement(notional, config.mm_bps);
    }
    Ok(result)
}

pub fn sol_rent_fee(perp_asset_map: &AccountInfo, lamports: u64, slot: u64) -> Result<u64, ProgramError> {
    phoenix_owned(perp_asset_map)?;
    let data = perp_asset_map.try_borrow_data()?;
    let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| PoolError::InvalidAccount)?;
    let metadata = map
        .find_by_symbol(SOL)
        .map_err(|_| PoolError::InvalidAccount)?
        .ok_or(PoolError::MarketDisabled)?
        .metadata;
    let params = metadata.static_market_params();
    let price = metadata.oracle_price().mark_price.price;
    if price.ticks.as_inner() == 0 || slot.saturating_sub(price.slot) > MAX_MARK_AGE_SLOTS {
        return Err(PoolError::StaleMark.into());
    }
    let mark = i128::from(price.ticks.as_inner()) * i128::from(params.tick_size.as_inner());
    let mark = i64::try_from(mark).map_err(|_| PoolError::MathOverflow)?;
    Ok(math::rent_fee(lamports, mark, params.base_lot_decimals)?)
}

pub fn taker_fees(orderbook: &AccountInfo, expected: &Pubkey) -> Result<u64, ProgramError> {
    phoenix_owned(orderbook)?;
    if orderbook.key() != expected {
        return Err(PoolError::InvalidAccount.into());
    }
    let data = orderbook.try_borrow_data()?;
    let header: OrderbookHeader = bytemuck::try_pod_read_unaligned(
        data.get(..size_of::<OrderbookHeader>())
            .ok_or(PoolError::InvalidAccount)?,
    )
    .map_err(|_| PoolError::InvalidAccount)?;
    Ok(header.total_taker_quote_lot_fees.as_inner())
}
