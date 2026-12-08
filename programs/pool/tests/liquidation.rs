mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const LOTS: u64 = 400;

fn funded(h: &mut Harness, actor: &str) -> Pubkey {
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey(actor);
    let alias_usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor(actor, DEPOSIT);
    let open = h.open_user(alias, payer);
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![open, deposit], "payer", "fund");
    alias
}

fn levered_long() -> (Harness, Pubkey, Pubkey) {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    h.context.send_instructions(vec![init, market], "payer", "init");
    h.prime_market();
    let trader = funded(&mut h, "taker0");
    let keeper = funded(&mut h, "taker1");
    let open = h.order(trader, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open-levered-long");
    (h, trader, keeper)
}

fn sum_of_users(h: &Harness, users: &[Pubkey]) -> i64 {
    users.iter().map(|user| h.user_state(user).collateral).sum()
}

#[test]
fn healthy_account_cannot_be_liquidated() {
    let (mut h, trader, keeper) = levered_long();
    let ix = h.liquidate(keeper, trader, BTC, "BTC");
    let err = h
        .context
        .try_send_instructions_with_metadata(ix, "payer")
        .unwrap_err()
        .err;
    assert_eq!(
        err,
        TransactionError::InstructionError(1, InstructionError::Custom(PoolError::NotLiquidatable as u32))
    );
}

#[test]
fn underwater_long_is_closed_and_the_penalty_is_split() {
    let (mut h, trader, keeper) = levered_long();
    h.context.move_market_price_usd("BTC", 80_000.0);
    let keeper_before = h.user_state(&keeper).collateral;

    let ix = h.liquidate(keeper, trader, BTC, "BTC");
    h.context.send_instructions(ix, "payer", "liquidate");

    let user = h.user_state(&trader);
    assert_eq!(user.positions[0].base_lots, 0);
    let reward = h.user_state(&keeper).collateral - keeper_before;
    assert!(reward > 0, "liquidator is paid");
    let pool = h.pool_state();
    assert!(pool.insurance >= reward, "insurance gets the other half");
    assert_eq!(pool.total_collateral, sum_of_users(&h, &[trader, keeper]));
    assert_eq!(h.pool_trader_base(), 0);
}

#[test]
fn bad_debt_is_written_off_against_insurance_and_pauses_the_pool() {
    let (mut h, trader, keeper) = levered_long();
    h.context.send_fixture_transaction("orderbookCancelLevels");
    h.context.move_market_price_usd("BTC", 70_000.0);
    h.rest_bid("BTC", 67_000.0, LOTS);

    let ix = h.liquidate(keeper, trader, BTC, "BTC");
    h.context.send_instructions(ix, "payer", "liquidate-bad-debt");

    let user = h.user_state(&trader);
    assert_eq!(user.positions[0].base_lots, 0);
    assert_eq!(user.collateral, 0);
    let pool = h.pool_state();
    assert!(pool.insurance < 0);
    assert_eq!(pool.paused, 1);
    assert_eq!(pool.total_collateral, sum_of_users(&h, &[trader, keeper]));
}

#[test]
fn many_tiny_bids_slow_a_liquidation_down_but_cannot_block_it() {
    let (mut h, trader, keeper) = levered_long();
    h.context.send_fixture_transaction("orderbookCancelLevels");
    h.context.move_market_price_usd("BTC", 80_000.0);
    h.rest_bid("BTC", 77_000.0, LOTS);
    for i in 0..200u32 {
        let price = 79_990.0 - 10.0 * f64::from(i);
        // Phoenix limits each trader's open orders
        let placed = ["orderbookTrader", "splineTrader", "stopLossTaker"]
            .iter()
            .any(|actor| h.try_rest_bid(actor, "BTC", price, 1));
        assert!(placed, "bid {i}");
    }

    for _ in 0..4 {
        let before = h.user_state(&trader).positions[0].base_lots;
        let ix = h.liquidate(keeper, trader, BTC, "BTC");
        let sent = h
            .context
            .try_send_instructions_with_metadata(ix, "payer")
            .unwrap();
        eprintln!("{before} lots, {} compute units", sent.compute_units_consumed);
        assert!(sent.compute_units_consumed < 1_000_000);
        assert!(h.user_state(&trader).positions[0].base_lots < before);
        h.context.svm.expire_blockhash();
    }
    assert_eq!(h.user_state(&trader).positions[0].base_lots, 0);
    assert_eq!(h.equity_gap(&[trader, keeper], &["BTC"]), 0);
}

#[test]
fn a_partly_closed_bankrupt_account_is_written_off_at_once_and_keeps_no_upside() {
    let (mut h, trader, keeper) = levered_long();
    h.context.send_fixture_transaction("orderbookCancelLevels");
    h.context.move_market_price_usd("BTC", 60_000.0);
    h.rest_bid("BTC", 59_000.0, 1);
    let keeper_before = h.user_state(&keeper).collateral;

    let ix = h.liquidate(keeper, trader, BTC, "BTC");
    h.context.send_instructions(ix, "payer", "liquidate-part");

    let user = h.user_state(&trader);
    assert_eq!(user.collateral, 0);
    assert!(user.positions.iter().all(|position| position.base_lots == 0));
    assert_eq!(
        h.user_state(&keeper).collateral,
        keeper_before,
        "no reward out of other users' money"
    );
    let pool = h.pool_state();
    assert_eq!(pool.books[0].insurance.base_lots, LOTS as i64 - 1);
    assert!(
        pool.insurance < -500_000_000,
        "the open part of the loss counts too"
    );
    assert_eq!(pool.paused, 1);
    assert_eq!(pool.total_collateral, sum_of_users(&h, &[trader, keeper]));
    assert_eq!(h.equity_gap(&[trader, keeper], &["BTC"]), 0);

    h.context.move_market_price_usd("BTC", 55_000.0);
    h.rest_bid("BTC", 54_900.0, 1);
    let close = h.close_insurance(keeper, BTC, "BTC");
    h.context.send_instructions(close, "payer", "close-part");
    let later = h.pool_state();
    let fall = pool.insurance - later.insurance;
    assert_eq!(later.books[0].insurance.base_lots, LOTS as i64 - 2);
    assert!(
        fall > 190_000_000,
        "a further fall counts before the position is closed: {fall}"
    );
    assert_eq!(h.equity_gap(&[trader, keeper], &["BTC"]), 0);
}
