use crate::PoolError;
use crate::state::Position;

pub const BPS: i128 = 10_000;

fn to_i64(value: i128) -> Result<i64, PoolError> {
    i64::try_from(value).map_err(|_| PoolError::MathOverflow)
}

fn div_floor(numerator: i128, denominator: i128) -> i128 {
    let quotient = numerator / denominator;
    if numerator % denominator != 0 && (numerator < 0) != (denominator < 0) {
        quotient - 1
    } else {
        quotient
    }
}

fn div_ceil(numerator: i128, denominator: i128) -> i128 {
    -div_floor(-numerator, denominator)
}

pub const CENT: u64 = 10_000;
const LAMPORTS_PER_SOL: i128 = 1_000_000_000;

pub fn rent_fee(lamports: u64, mark: i64, base_lot_decimals: i8) -> Result<u64, PoolError> {
    if mark <= 0 {
        return Err(PoolError::StaleMark);
    }
    let overflow = PoolError::MathOverflow;
    let scale = 10i128
        .checked_pow(u32::from(base_lot_decimals.unsigned_abs()))
        .ok_or(overflow)?;
    let value = i128::from(lamports)
        .checked_mul(i128::from(mark))
        .ok_or(overflow)?;
    let (numerator, denominator) = if base_lot_decimals >= 0 {
        (value.checked_mul(scale).ok_or(overflow)?, LAMPORTS_PER_SOL)
    } else {
        (value, LAMPORTS_PER_SOL.checked_mul(scale).ok_or(overflow)?)
    };
    let cent = denominator.checked_mul(i128::from(CENT)).ok_or(overflow)?;
    let cents = div_ceil(numerator, cent) + 1;
    u64::try_from(cents * i128::from(CENT)).map_err(|_| overflow)
}

pub fn withdrawal_debit(amount: u64, total_collateral: i64, insurance: i64) -> Result<i64, PoolError> {
    let amount = i128::from(amount);
    if insurance >= 0 {
        return to_i64(amount);
    }
    let claims = i128::from(total_collateral);
    let backed = claims + i128::from(insurance);
    if backed <= 0 {
        return Err(PoolError::InsufficientMargin);
    }
    to_i64(div_ceil(amount * claims, backed))
}

pub fn funding_payment(position: &Position, cumulative_funding: i64) -> Result<i64, PoolError> {
    let rate_change = i128::from(cumulative_funding) - i128::from(position.funding_snapshot);
    to_i64(-rate_change * i128::from(position.base_lots))
}

pub fn unrealized_pnl(position: &Position, mark: i64) -> i128 {
    if position.base_lots == 0 {
        return 0;
    }
    i128::from(position.base_lots) * i128::from(mark) + i128::from(position.virtual_quote_lots)
}

pub fn entry_quote(base_lots: i64, mark: i64) -> Result<i64, PoolError> {
    to_i64(-i128::from(base_lots) * i128::from(mark))
}

pub fn notional(position: &Position, mark: i64) -> i128 {
    i128::from(position.base_lots).abs() * i128::from(mark)
}

pub fn requirement(notional: i128, bps: u16) -> i128 {
    (notional * i128::from(bps) + BPS - 1) / BPS
}

pub fn apply_fill(position: &mut Position, delta_base: i64, fill_quote: u64) -> Result<i64, PoolError> {
    if delta_base == 0 {
        return Ok(0);
    }
    let current_base = i128::from(position.base_lots);
    let delta = i128::from(delta_base);
    let fill_virtual_quote = -delta.signum() * i128::from(fill_quote);
    let current_quote = i128::from(position.virtual_quote_lots);

    if current_base == 0 || current_base.signum() == delta.signum() {
        position.base_lots = to_i64(current_base + delta)?;
        position.virtual_quote_lots = to_i64(current_quote + fill_virtual_quote)?;
        return Ok(0);
    }

    let close = if delta.abs() > current_base.abs() {
        -current_base
    } else {
        delta
    };
    let quote_to_close = div_floor(fill_virtual_quote * close, delta);
    let quote_to_enter = div_ceil(current_quote * close, current_base);
    let mut base = current_base + close;
    let mut quote = current_quote + quote_to_enter;
    let mut realized = quote_to_close - quote_to_enter;
    if base == 0 {
        realized += quote;
        base = delta - close;
        quote = fill_virtual_quote - quote_to_close;
    }
    position.base_lots = to_i64(base)?;
    position.virtual_quote_lots = to_i64(quote)?;
    to_i64(realized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;

    fn position(base: i64, quote: i64) -> Position {
        Position {
            base_lots: base,
            virtual_quote_lots: quote,
            ..Position::zeroed()
        }
    }

    #[test]
    fn opening_and_adding_realizes_nothing() {
        let mut p = position(0, 0);
        assert_eq!(apply_fill(&mut p, 10, 800).unwrap(), 0);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (10, -800));
        assert_eq!(apply_fill(&mut p, 10, 1_000).unwrap(), 0);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (20, -1_800));
    }

    #[test]
    fn reducing_a_long_realizes_the_closed_part_at_entry() {
        let mut p = position(10, -800);
        assert_eq!(apply_fill(&mut p, -4, 360).unwrap(), 40);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (6, -480));
    }

    #[test]
    fn reducing_a_short_realizes_the_closed_part_at_entry() {
        let mut p = position(-10, 1_200);
        assert_eq!(apply_fill(&mut p, 4, 400).unwrap(), 80);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (-6, 720));
    }

    #[test]
    fn closing_exactly_leaves_an_empty_position_and_realizes_everything() {
        let mut p = position(10, -800);
        assert_eq!(apply_fill(&mut p, -10, 750).unwrap(), -50);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (0, 0));
    }

    #[test]
    fn flipping_closes_then_opens_the_rest_at_the_fill_price() {
        let mut p = position(10, -800);
        assert_eq!(apply_fill(&mut p, -15, 1_350).unwrap(), 100);
        assert_eq!((p.base_lots, p.virtual_quote_lots), (-5, 450));
    }

    #[test]
    fn partial_closes_round_realized_pnl_down_and_keep_the_rest_in_the_position() {
        let mut long = position(3, -1_000);
        assert_eq!(apply_fill(&mut long, -1, 340).unwrap(), 6);
        assert_eq!((long.base_lots, long.virtual_quote_lots), (2, -666));

        let mut short = position(-3, 1_000);
        assert_eq!(apply_fill(&mut short, 1, 320).unwrap(), 13);
        assert_eq!((short.base_lots, short.virtual_quote_lots), (-2, 667));

        let mut flip = position(3, -1_000);
        assert_eq!(apply_fill(&mut flip, -4, 1_301).unwrap(), -25);
        assert_eq!((flip.base_lots, flip.virtual_quote_lots), (-1, 326));
    }

    #[test]
    fn rent_is_priced_at_the_sol_mark_rounded_up_to_the_cent_plus_one_cent() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../testdata/vectors.json")).unwrap();
        for case in vectors["rentFees"]["cases"].as_array().unwrap() {
            let [lamports, mark, decimals, fee] = [0, 1, 2, 3].map(|i| case[i].as_i64().unwrap());
            assert_eq!(
                rent_fee(lamports as u64, mark, decimals as i8).unwrap(),
                fee as u64,
                "{case}"
            );
        }
        assert!(rent_fee(1, 0, 3).is_err());
        assert!(rent_fee(1, -5, 3).is_err());
    }

    #[test]
    fn withdrawals_pay_in_full_unless_insurance_is_negative() {
        assert_eq!(withdrawal_debit(1_000, 10_000, 0).unwrap(), 1_000);
        assert_eq!(withdrawal_debit(1_000, 10_000, 5).unwrap(), 1_000);
        assert_eq!(withdrawal_debit(1_000, 10_000, -2_000).unwrap(), 1_250);
        assert_eq!(withdrawal_debit(1, 10_000, -1).unwrap(), 2);
        assert!(withdrawal_debit(1, 10_000, -10_000).is_err());
        assert!(withdrawal_debit(1, -5, -1).is_err());
    }

    #[test]
    fn the_haircut_ratio_stays_fixed_until_everyone_has_left() {
        let (mut total, mut insurance) = (10_000i64, -2_000i64);
        let mut paid = 0i64;
        for _ in 0..4 {
            let debit = withdrawal_debit(2_000, total, insurance).unwrap();
            total -= debit;
            insurance += debit - 2_000;
            paid += 2_000;
        }
        assert_eq!((total, insurance, paid), (0, 0, 8_000));
    }

    #[test]
    fn unrealized_pnl_and_funding_follow_phoenix_signs() {
        let long = Position {
            funding_snapshot: 100,
            ..position(10, -800)
        };
        assert_eq!(unrealized_pnl(&long, 90), 100);
        assert_eq!(funding_payment(&long, 130).unwrap(), -300);
        let short = Position {
            funding_snapshot: 100,
            ..position(-10, 1_200)
        };
        assert_eq!(unrealized_pnl(&short, 110), 100);
        assert_eq!(funding_payment(&short, 130).unwrap(), 300);
    }

    #[test]
    fn requirement_rounds_up() {
        assert_eq!(requirement(1_001, 2_000), 201);
        assert_eq!(requirement(1_000, 2_000), 200);
    }

    #[test]
    fn overflow_is_an_error_not_a_wrap() {
        let mut p = position(i64::MAX, 0);
        assert!(apply_fill(&mut p, 1, 0).is_err());
    }
}
