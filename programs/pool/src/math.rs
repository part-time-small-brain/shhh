use crate::PoolError;
use crate::state::Position;

pub const BPS: i128 = 10_000;

fn to_i64(value: i128) -> Result<i64, PoolError> {
    i64::try_from(value).map_err(|_| PoolError::MathOverflow)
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
    let quote_to_close = fill_virtual_quote * close / delta;
    let quote_to_enter = current_quote * close / current_base;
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
