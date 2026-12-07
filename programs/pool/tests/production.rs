mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const SOL: u8 = 1;

fn custom(index: u8, error: PoolError) -> TransactionError {
    TransactionError::InstructionError(index, InstructionError::Custom(error as u32))
}

fn funded(h: &mut Harness, actor: &str) -> Pubkey {
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey(actor);
    let alias_usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor(actor, 2 * DEPOSIT);
    let open = h.open_user(alias, payer);
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![open, deposit], "payer", "fund");
    alias
}

fn setup() -> (Harness, Pubkey, Pubkey, Pubkey) {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let btc = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    let sol = h.add_market(payer, SOL, "SOL", 2_000, 1_000);
    h.context.send_instructions(vec![init, btc, sol], "payer", "init");
    h.prime_market();
    let a = funded(&mut h, "taker0");
    let b = funded(&mut h, "taker1");
    (h, payer, a, b)
}

#[test]
fn phoenix_closing_part_of_the_pool_goes_to_insurance_and_users_are_untouched() {
    let (mut h, payer, a, b) = setup();
    let long_a = h.order(a, BTC, "BTC", true, 100, false);
    let long_b = h.order(b, BTC, "BTC", true, 50, false);
    h.context.send_instructions(long_a, "payer", "a");
    h.context.send_instructions(long_b, "payer", "b");
    let before_a = h.user_state(&a);
    let before_b = h.user_state(&b);
    let insurance_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let seed = h.fund_insurance(a, insurance_usdc, DEPOSIT / 2);
    h.context.send_instructions(vec![seed], "payer", "seed-insurance");
    let _ = payer;

    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -60, 60 * mark);
    let order = h.order(a, BTC, "BTC", true, 1, false);
    h.context.send_instructions(order, "payer", "next-order-absorbs");

    let pool = h.pool_state();
    assert_eq!(pool.books[0].insurance.base_lots, -60);
    assert_eq!(
        h.user_state(&b).positions[0].base_lots,
        before_b.positions[0].base_lots
    );
    assert_eq!(
        h.user_state(&a).positions[0].base_lots,
        before_a.positions[0].base_lots + 1
    );
    assert_eq!(h.pool_trader_base(), 151 - 60);

    let close = h.close_insurance(b, BTC, "BTC");
    h.context.send_instructions(close, "payer", "close-insurance");
    assert_eq!(h.pool_state().books[0].insurance.base_lots, 0);
    assert_eq!(h.pool_trader_base(), 151);
}

#[test]
fn reconcile_is_permissionless_and_pauses_when_insurance_goes_negative() {
    let (mut h, _, a, _) = setup();
    let long = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(long, "payer", "long");
    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -100, 100 * mark / 2);
    h.context
        .send_instructions(vec![h.reconcile()], "payer", "reconcile");
    let pool = h.pool_state();
    assert!(pool.insurance < 0);
    assert_eq!(pool.paused, 1);
    let more = h.order(a, BTC, "BTC", true, 1, false);
    let err = h
        .context
        .try_send_instructions_with_metadata(more, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::Paused));
}

#[test]
fn protocol_fee_is_charged_and_only_the_admin_can_claim_it() {
    let (mut h, payer, a, b) = setup();
    let fee = h.set_fee(payer, 5);
    h.context.send_instructions(vec![fee], "payer", "fee");
    let before = h.user_state(&a).collateral;
    let open = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(open, "payer", "open");
    let earned = h.pool_state().protocol_fees;
    assert!(earned > 0);
    assert!(h.user_state(&a).collateral <= before - earned);

    let stranger_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let steal = h.claim_fees(b, stranger_usdc, earned as u64);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![steal], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::Unauthorized));

    let too_much = h.claim_fees(payer, stranger_usdc, earned as u64 + 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![too_much], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::InsufficientMargin));

    let tokens = h.context.token_amount(&stranger_usdc);
    let claim = h.claim_fees(payer, stranger_usdc, earned as u64);
    h.context.send_instructions(vec![claim], "payer", "claim");
    assert_eq!(h.context.token_amount(&stranger_usdc), tokens + earned as u64);
    assert_eq!(h.pool_state().protocol_fees, 0);

    let too_high = h.set_fee(payer, 11);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![too_high], "payer")
        .unwrap_err()
        .err;
    assert_eq!(
        err,
        TransactionError::InstructionError(0, InstructionError::InvalidArgument)
    );
}

#[test]
fn margin_is_cross_margin_across_a_users_markets() {
    let (mut h, _, a, _) = setup();
    let btc = h.order(a, BTC, "BTC", true, 250, false);
    let sol = h.order(a, SOL, "SOL", false, 1_000, false);
    h.context.send_instructions(btc, "payer", "btc");
    h.context.send_instructions(sol, "payer", "sol");
    let user = h.user_state(&a);
    let open: Vec<_> = user
        .positions
        .iter()
        .filter(|p| p.base_lots != 0)
        .map(|p| p.market_index)
        .collect();
    assert_eq!(open.len(), 2);
    assert!(open.contains(&BTC) && open.contains(&SOL));

    let alias_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let all = h.withdraw(a, user_pda(&h.program_id, &a), alias_usdc, DEPOSIT / 2);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![all], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::InsufficientMargin));

    let big_btc = h.order(a, BTC, "BTC", true, 250, false);
    let err = h
        .context
        .try_send_instructions_with_metadata(big_btc, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::InsufficientMargin));
}

#[test]
fn stale_mark_freezes_users_with_positions_but_not_flat_users() {
    let (mut h, _, a, b) = setup();
    let open = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(open, "payer", "open");
    let slot = h.context.svm.get_sysvar::<solana_clock::Clock>().slot;
    h.context.svm.warp_to_slot(slot + 200);

    let more = h.order(a, BTC, "BTC", true, 1, false);
    let err = h
        .context
        .try_send_instructions_with_metadata(more, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::StaleMark));

    let usdc_a = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let frozen = h.withdraw(a, user_pda(&h.program_id, &a), usdc_a, 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![frozen], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::StaleMark));

    let usdc_b = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let flat = h.withdraw(b, user_pda(&h.program_id, &b), usdc_b, DEPOSIT);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![flat], "payer")
        .unwrap_err()
        .err;
    assert!(
        matches!(err, TransactionError::InstructionError(0, InstructionError::Custom(code)) if !(6000..7000).contains(&code)),
        "Phoenix itself blocks withdrawals while its marks are stale and the pool holds positions: {err:?}"
    );

    h.context.move_market_price_usd("BTC", 100_000.0);
    h.context.move_market_price_usd("SOL", 150.0);
    let flat = h.withdraw(b, user_pda(&h.program_id, &b), usdc_b, DEPOSIT);
    h.context
        .send_instructions(vec![flat], "payer", "flat-withdraw-after-prices-resume");
}

#[test]
fn a_user_flattening_the_pool_with_an_open_insurance_position_keeps_equity_exact() {
    let (mut h, _, a, b) = setup();
    let users = [a, b];
    let long_a = h.order(a, BTC, "BTC", true, 100, false);
    let long_b = h.order(b, BTC, "BTC", true, 50, false);
    h.context.send_instructions(long_a, "payer", "a");
    h.context.send_instructions(long_b, "payer", "b");
    h.bump_funding("BTC", 5_000);
    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -60, 60 * mark);
    h.context
        .send_instructions(vec![h.reconcile()], "payer", "absorb-adl");
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);
    let insurance_after_adl = h.pool_state().insurance;

    h.bump_funding("BTC", -3_000);
    let close_a = h.order(a, BTC, "BTC", false, 90, true);
    h.context
        .send_instructions(close_a, "payer", "a-flattens-the-pool");
    assert_eq!(h.pool_trader_base(), 0);
    assert_eq!(
        h.pool_state().insurance,
        insurance_after_adl,
        "own trade leaves no residual"
    );
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);

    h.bump_funding("BTC", 2_000);
    h.context
        .send_instructions(vec![h.reconcile()], "payer", "reconcile-flat");
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);
    let close = h.close_insurance(b, BTC, "BTC");
    h.context.send_instructions(close, "payer", "close-insurance");
    assert_eq!(h.pool_state().books[0].insurance.base_lots, 0);
    assert_eq!(h.pool_state().books[0].insurance.virtual_quote_lots, 0);
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);
}

#[test]
fn full_adl_with_funding_then_closing_insurance_keeps_equity_exact() {
    let (mut h, _, a, b) = setup();
    let users = [a, b];
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let seed = h.fund_insurance(a, usdc, DEPOSIT / 2);
    h.context.send_instructions(vec![seed], "payer", "seed-insurance");
    let long = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(long, "payer", "long");
    h.bump_funding("BTC", 7_000);
    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -100, 100 * mark);
    let order = h.order(b, SOL, "SOL", true, 100, false);
    h.context
        .send_instructions(order, "payer", "next-instruction-absorbs");
    assert_eq!(h.pool_state().books[0].insurance.base_lots, -100);
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);
    h.bump_funding("BTC", 4_000);
    let close = h.close_insurance(b, BTC, "BTC");
    h.context.send_instructions(close, "payer", "close-insurance");
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), 0);
}

#[test]
fn a_deposit_after_an_unreconciled_loss_is_refused() {
    let (mut h, _, a, b) = setup();
    let long = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(long, "payer", "long");
    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -100, 100 * mark / 2);
    let usdc_b = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let deposit = h.deposit(b, user_pda(&h.program_id, &b), usdc_b, DEPOSIT / 10);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![deposit], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::Paused));
}

#[test]
fn fees_cannot_be_claimed_while_insurance_is_negative() {
    let (mut h, payer, a, _) = setup();
    let fee = h.set_fee(payer, 5);
    h.context.send_instructions(vec![fee], "payer", "fee");
    let long = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(long, "payer", "long");
    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -100, 100 * mark / 2);
    h.context
        .send_instructions(vec![h.reconcile()], "payer", "reconcile");
    let usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let claim = h.claim_fees(payer, usdc, 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![claim], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::Paused));
}

#[test]
fn withdrawals_stay_open_while_paused_and_pay_pro_rata_while_insurance_is_negative() {
    let (mut h, payer, a, b) = setup();
    let users = [a, b];
    let long = h.order(a, BTC, "BTC", true, 100, false);
    h.context.send_instructions(long, "payer", "long");
    let pause = h.set_paused(payer, 1);
    h.context.send_instructions(vec![pause], "payer", "admin-pause");
    let usdc_a = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let usdc_b = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let with_position = h.withdraw(a, user_pda(&h.program_id, &a), usdc_a, DEPOSIT / 10);
    h.context
        .send_instructions(vec![with_position], "payer", "withdraw-while-admin-paused");

    let mark = h.mark("BTC") as u64;
    h.simulate_phoenix_close("BTC", -100, 100 * mark * 9 / 10);
    h.context
        .send_instructions(vec![h.reconcile()], "payer", "reconcile-loss");
    let pool = h.pool_state();
    assert!(pool.insurance < 0);
    let gap = h.equity_gap(&users, &["BTC", "SOL"]);

    let amount = DEPOSIT / 2;
    let usdc_before = h.context.token_amount(&usdc_b);
    let flat = h.withdraw(b, user_pda(&h.program_id, &b), usdc_b, amount);
    h.context
        .send_instructions(vec![flat], "payer", "withdraw-with-negative-insurance");

    assert_eq!(h.context.token_amount(&usdc_b), usdc_before + amount);
    let debit = DEPOSIT as i64 - h.user_state(&b).collateral;
    let (claims, backed) = (
        i128::from(pool.total_collateral),
        i128::from(pool.total_collateral + pool.insurance),
    );
    assert!(i128::from(debit) * backed >= i128::from(amount) * claims);
    assert!(i128::from(debit - 1) * backed < i128::from(amount) * claims);
    let after = h.pool_state();
    assert_eq!(after.insurance, pool.insurance + debit - amount as i64);
    assert_eq!(after.total_collateral, pool.total_collateral - debit);
    assert_eq!(h.equity_gap(&users, &["BTC", "SOL"]), gap);

    let everything = h.withdraw(
        b,
        user_pda(&h.program_id, &b),
        usdc_b,
        (DEPOSIT as i64 - debit) as u64,
    );
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![everything], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::InsufficientMargin));
}

#[test]
fn an_undecodable_unrelated_market_does_not_freeze_traders() {
    let (mut h, _, a, _) = setup();
    h.garble_market_symbol("ETH");
    let open = h.order(a, BTC, "BTC", true, 10, false);
    h.context
        .send_instructions(open, "payer", "order-next-to-a-garbled-market");
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let withdraw = h.withdraw(a, user_pda(&h.program_id, &a), usdc, 1);
    h.context
        .send_instructions(vec![withdraw], "payer", "withdraw-with-position");
}
