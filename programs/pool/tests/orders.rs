mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const LOTS: u64 = 25;

fn custom(index: u8, error: PoolError) -> TransactionError {
    TransactionError::InstructionError(index, InstructionError::Custom(error as u32))
}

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

fn setup() -> (Harness, Pubkey) {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    h.context.send_instructions(vec![init, market], "payer", "init");
    h.prime_market();
    let alias = funded(&mut h, "taker0");
    (h, alias)
}

#[test]
fn open_and_close_a_long_mirrors_phoenix_exactly() {
    let (mut h, alias) = setup();
    let phoenix_before = h.pool_trader_collateral();

    let open = h.order(alias, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open-long");
    let user = h.user_state(&alias);
    assert_eq!(user.positions[0].base_lots, LOTS as i64);
    assert!(user.positions[0].virtual_quote_lots < 0);
    assert_eq!(h.pool_trader_base(), LOTS as i64);
    assert_eq!(
        user.positions[0].virtual_quote_lots,
        h.pool_trader_virtual_quote(),
        "entry matches Phoenix"
    );
    let fee = DEPOSIT as i64 - user.collateral;
    assert!(fee > 0, "taker fee charged to the user");
    assert_eq!(
        h.pool_trader_collateral() - phoenix_before,
        -fee,
        "user pays exactly Phoenix's fee"
    );
    assert_eq!(h.pool_state().total_collateral, user.collateral);

    let close = h.order(alias, BTC, "BTC", false, LOTS, true);
    h.context.send_instructions(close, "payer", "close-long");
    let user = h.user_state(&alias);
    assert_eq!(user.positions[0].base_lots, 0);
    assert_eq!(user.positions[0].virtual_quote_lots, 0);
    assert_eq!(h.pool_trader_base(), 0);
    assert_eq!(
        h.pool_trader_collateral(),
        user.collateral,
        "single user: ledger equals Phoenix"
    );
    assert_eq!(h.pool_state().total_collateral, user.collateral);
}

#[test]
fn opposite_users_both_keep_their_own_positions() {
    let (mut h, long) = setup();
    let short = funded(&mut h, "taker1");
    let buy = h.order(long, BTC, "BTC", true, LOTS, false);
    let sell = h.order(short, BTC, "BTC", false, LOTS, false);
    h.context.send_instructions(buy, "payer", "long");
    h.context.send_instructions(sell, "payer", "short");
    assert_eq!(h.user_state(&long).positions[0].base_lots, LOTS as i64);
    assert_eq!(h.user_state(&short).positions[0].base_lots, -(LOTS as i64));
    assert_eq!(h.pool_trader_base(), 0);
    let total = h.user_state(&long).collateral + h.user_state(&short).collateral;
    assert_eq!(h.pool_state().total_collateral, total);
}

#[test]
fn order_beyond_own_initial_margin_fails_even_when_the_pool_could_cover_it() {
    let (mut h, alias) = setup();
    funded(&mut h, "taker1");
    let too_big = h.order(alias, BTC, "BTC", true, 600, false);
    let err = h
        .context
        .try_send_instructions_with_metadata(too_big, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::InsufficientMargin));
    assert_eq!(h.user_state(&alias).positions[0].base_lots, 0);
}

#[test]
fn reduce_only_cannot_open_or_grow() {
    let (mut h, alias) = setup();
    let open_with_reduce = h.order(alias, BTC, "BTC", true, LOTS, true);
    let err = h
        .context
        .try_send_instructions_with_metadata(open_with_reduce, "payer")
        .unwrap_err()
        .err;
    assert_eq!(
        err,
        TransactionError::InstructionError(1, InstructionError::InvalidArgument)
    );

    let open = h.order(alias, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open");
    let overshoot = h.order(alias, BTC, "BTC", false, LOTS + 1, true);
    let err = h
        .context
        .try_send_instructions_with_metadata(overshoot, "payer")
        .unwrap_err()
        .err;
    assert_eq!(
        err,
        TransactionError::InstructionError(1, InstructionError::InvalidArgument)
    );
}

#[test]
fn paused_pool_allows_closing_but_not_opening() {
    let (mut h, alias) = setup();
    let open = h.order(alias, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open");
    let payer = h.context.signer_pubkey("payer");
    let pause = h.set_paused(payer, 1);
    h.context.send_instructions(vec![pause], "payer", "pause");

    let more = h.order(alias, BTC, "BTC", true, LOTS, false);
    let err = h
        .context
        .try_send_instructions_with_metadata(more, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::Paused));
    let close = h.order(alias, BTC, "BTC", false, LOTS, true);
    h.context.send_instructions(close, "payer", "close-while-paused");
}

#[test]
fn withdraw_with_open_position_is_limited_to_free_collateral() {
    let (mut h, alias) = setup();
    let open = h.order(alias, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open");
    let alias_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let user = user_pda(&h.program_id, &alias);
    let all = h.withdraw(alias, user, alias_usdc, DEPOSIT);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![all], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::InsufficientMargin));
    let some = h.withdraw(alias, user, alias_usdc, DEPOSIT / 2);
    h.context.send_instructions(vec![some], "payer", "withdraw-free");
}

#[test]
fn only_admin_can_change_config() {
    let (mut h, _) = setup();
    let stranger = h.context.actor_pubkey("taker1");
    let pause = h.set_paused(stranger, 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![pause], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::Unauthorized));
}

#[test]
fn closing_into_a_far_away_bid_is_bounded_by_the_mark_band() {
    let (mut h, alias) = setup();
    funded(&mut h, "taker1");
    let open = h.order(alias, BTC, "BTC", true, LOTS, false);
    h.context.send_instructions(open, "payer", "open");
    h.context.send_fixture_transaction("orderbookCancelLevels");
    h.rest_bid("BTC", 20_000.0, LOTS);
    let dump = h.order(alias, BTC, "BTC", false, LOTS, true);
    let err = h
        .context
        .try_send_instructions_with_metadata(dump, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(1, PoolError::SlippageExceeded));
    assert!(h.user_state(&alias).collateral > 0);
}
