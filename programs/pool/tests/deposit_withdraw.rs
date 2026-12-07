mod common;

use common::{DEPOSIT, Harness, set_deposit_cooldown, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

fn custom(error: PoolError) -> TransactionError {
    TransactionError::InstructionError(0, InstructionError::Custom(error as u32))
}

fn setup() -> (
    Harness,
    solana_pubkey::Pubkey,
    solana_pubkey::Pubkey,
    solana_pubkey::Pubkey,
) {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let alias_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, open], "payer", "init-and-open");
    (h, payer, alias, alias_usdc)
}

#[test]
fn deposit_credits_exactly_what_phoenix_credits_and_withdraw_returns_it() {
    let (mut h, _, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    assert!(h.user_discriminator_ok(&alias));

    let trader_before = h.pool_trader_collateral();
    let usdc_before = h.context.token_amount(&alias_usdc);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");

    let credited = h.pool_trader_collateral() - trader_before;
    assert!(credited > 0);
    assert_eq!(h.user_state(&alias).collateral, credited);
    assert_eq!(h.pool_state().total_collateral, credited);
    assert_eq!(h.context.token_amount(&alias_usdc), usdc_before - DEPOSIT);

    let withdraw = h.withdraw(alias, user, alias_usdc, DEPOSIT / 2);
    h.context.send_instructions(vec![withdraw], "payer", "withdraw");
    let remaining = h.user_state(&alias).collateral;
    assert_eq!(remaining, h.pool_trader_collateral() - trader_before);
    assert_eq!(h.pool_state().total_collateral, remaining);
    assert_eq!(
        h.context.token_amount(&alias_usdc),
        usdc_before - DEPOSIT + DEPOSIT / 2
    );
}

#[test]
fn another_signer_cannot_withdraw_from_a_user_account() {
    let (mut h, _, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");

    let thief = h.context.actor_pubkey("taker1");
    let thief_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let steal = h.withdraw(thief, user, thief_usdc, DEPOSIT);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![steal], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::Unauthorized));
}

#[test]
fn withdraw_more_than_collateral_fails_and_leaves_state_unchanged() {
    let (mut h, _, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    let second_alias = h.context.actor_pubkey("taker1");
    let second_user = user_pda(&h.program_id, &second_alias);
    let second_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker1", 10 * DEPOSIT);
    let open = h.open_user(second_alias, h.context.signer_pubkey("payer"));
    let second_deposit = h.deposit(second_alias, second_user, second_usdc, DEPOSIT);
    h.context
        .send_instructions(vec![deposit, open, second_deposit], "payer", "two-deposits");

    let before = h.user_state(&alias).collateral;
    let greedy = h.withdraw(alias, user, alias_usdc, DEPOSIT * 3 / 2);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![greedy], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::InsufficientMargin));
    assert_eq!(h.user_state(&alias).collateral, before);
}

#[test]
fn deposit_over_user_cap_fails() {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let alias_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let init = h.init_pool(payer, 1, u64::MAX);
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, open], "payer", "init-and-open");
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), alias_usdc, DEPOSIT);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![deposit], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::CapExceeded));
}

#[test]
fn init_pool_twice_fails() {
    let (mut h, payer, _, _) = setup();
    let again = h.init_pool(payer, 0, 0);
    assert!(
        h.context
            .try_send_instructions_with_metadata(vec![again], "payer")
            .is_err()
    );
}

#[test]
fn deposits_stop_while_phoenix_has_a_deposit_cooldown_so_nobody_can_hold_withdrawals() {
    let (mut h, _, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    set_deposit_cooldown(&mut h.context, 150);

    let griefs = [
        h.deposit(alias, user, alias_usdc, 1),
        h.fund_insurance(alias, alias_usdc, 1),
    ];
    for grief in griefs {
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![grief], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, custom(PoolError::PhoenixDepositCooldown));
    }

    let slot = h.context.svm.get_sysvar::<solana_clock::Clock>().slot;
    h.context.svm.warp_to_slot(slot + 151);
    let withdraw = h.withdraw(alias, user, alias_usdc, DEPOSIT);
    h.context
        .send_instructions(vec![withdraw], "payer", "withdraw-everything");
    assert_eq!(h.user_state(&alias).collateral, 0);
}

#[test]
fn lowering_caps_blocks_new_money_but_not_withdrawals() {
    let (mut h, payer, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    let caps = h.set_caps(payer, DEPOSIT / 2, DEPOSIT / 2);
    h.context
        .send_instructions(vec![deposit, caps], "payer", "deposit-then-lower-caps");

    let more = h.deposit(alias, user, alias_usdc, 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![more], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::CapExceeded));
    let withdraw = h.withdraw(alias, user, alias_usdc, DEPOSIT);
    h.context
        .send_instructions(vec![withdraw], "payer", "withdraw-over-cap");
    assert_eq!(h.user_state(&alias).collateral, 0);
}

#[test]
fn flat_user_withdraws_everything_while_funding_moves_in_either_direction() {
    for delta in [-1_000i64, 1_000] {
        let (mut h, payer, alias, alias_usdc) = setup();
        let market = h.add_market(payer, 0, "BTC", 2_000, 1_000);
        h.context.send_instructions(vec![market], "payer", "market");
        h.prime_market();
        let user = user_pda(&h.program_id, &alias);
        let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
        h.context.send_instructions(vec![deposit], "payer", "deposit");

        let trader = h.context.actor_pubkey("taker1");
        let trader_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
        h.context.airdrop_usdc_to_actor("taker1", DEPOSIT);
        let open = h.open_user(trader, payer);
        let fund = h.deposit(trader, user_pda(&h.program_id, &trader), trader_usdc, DEPOSIT);
        h.context
            .send_instructions(vec![open, fund], "payer", "fund-trader");
        let long = h.order(trader, 0, "BTC", true, 25, false);
        h.context.send_instructions(long, "payer", "long");
        h.bump_funding("BTC", delta);

        let before = h.context.token_amount(&alias_usdc);
        let all = h.withdraw(alias, user, alias_usdc, DEPOSIT);
        h.context.send_instructions(vec![all], "payer", "withdraw-all");
        assert_eq!(h.context.token_amount(&alias_usdc), before + DEPOSIT);
        assert_eq!(h.user_state(&alias).collateral, 0);

        let close = h.order(trader, 0, "BTC", false, 25, true);
        h.context.send_instructions(close, "payer", "close");
        assert_eq!(
            h.pool_trader_collateral(),
            h.user_state(&trader).collateral,
            "funding {delta}"
        );
    }
}

#[test]
fn prefunded_user_address_cannot_block_open_user() {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    h.context.send_instructions(vec![init], "payer", "init");
    h.context
        .svm
        .airdrop(&user_pda(&h.program_id, &alias), 1_000_000)
        .unwrap();
    let open = h.open_user(alias, payer);
    h.context.send_instructions(vec![open], "payer", "open-prefunded");
    assert!(h.user_discriminator_ok(&alias));
}

#[test]
fn insurance_can_be_funded_by_anyone() {
    let (mut h, _, alias, alias_usdc) = setup();
    let before = h.pool_trader_collateral();
    let fund = h.fund_insurance(alias, alias_usdc, DEPOSIT / 10);
    h.context.send_instructions(vec![fund], "payer", "fund-insurance");
    assert_eq!(h.pool_state().insurance, (DEPOSIT / 10) as i64);
    assert_eq!(h.pool_trader_collateral() - before, (DEPOSIT / 10) as i64);
    assert_eq!(h.pool_state().total_collateral, 0);
}

#[test]
fn only_the_pinned_admin_can_init_the_pool() {
    let mut h = Harness::new();
    let stranger = h.context.actor_pubkey("taker0");
    let init = h.init_pool(stranger, u64::MAX, u64::MAX);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![init], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::Unauthorized));
}

#[test]
fn withdraw_moves_exactly_the_amount_with_mainnet_fee_settings() {
    let (mut h, _, alias, alias_usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    let phoenix_before = h.pool_trader_collateral();
    let usdc_before = h.context.token_amount(&alias_usdc);
    let all = h.withdraw(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![all], "payer", "withdraw-all");
    assert_eq!(h.pool_trader_collateral(), phoenix_before - DEPOSIT as i64);
    assert_eq!(h.context.token_amount(&alias_usdc), usdc_before + DEPOSIT);
    assert_eq!(h.user_state(&alias).collateral, 0);
}

#[test]
fn paused_pool_still_takes_margin_from_users_with_positions_only() {
    let (mut h, payer, alias, alias_usdc) = setup();
    let market = h.add_market(payer, 0, "BTC", 2_000, 1_000);
    h.context.send_instructions(vec![market], "payer", "market");
    h.prime_market();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    let open = h.order(alias, 0, "BTC", true, 25, false);
    h.context.send_instructions(open, "payer", "open");

    let flat = h.context.actor_pubkey("taker1");
    let flat_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker1", DEPOSIT);
    let open_flat = h.open_user(flat, payer);
    let pause = h.set_paused(payer, 1);
    h.context
        .send_instructions(vec![open_flat, pause], "payer", "pause");

    let top_up = h.deposit(alias, user, alias_usdc, DEPOSIT / 10);
    h.context
        .send_instructions(vec![top_up], "payer", "top-up-while-paused");
    let new_money = h.deposit(flat, user_pda(&h.program_id, &flat), flat_usdc, DEPOSIT / 10);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![new_money], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::Paused));
}
