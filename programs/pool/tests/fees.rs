mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use pool::state::UserAccount;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const DEPOSIT_FEE: i64 = 10_000;
const WITHDRAW_FEE: i64 = 20_000;
const ORDER_FEE: i64 = 5_000;
const TOKEN_ACCOUNT_LEN: usize = 165;

fn custom(index: u8, error: PoolError) -> TransactionError {
    TransactionError::InstructionError(index, InstructionError::Custom(error as u32))
}

fn setup() -> (Harness, Pubkey, Pubkey, Pubkey) {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    let fees = h.set_fees(
        payer,
        DEPOSIT_FEE as u64,
        WITHDRAW_FEE as u64,
        ORDER_FEE as u64,
        1,
    );
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, market, fees, open], "payer", "init");
    h.prime_market();
    (h, payer, alias, usdc)
}

fn expected_setup_fee(h: &Harness, with_usdc_account: bool) -> i64 {
    let rent = h
        .context
        .svm
        .minimum_balance_for_rent_exemption(size_of::<UserAccount>())
        + if with_usdc_account {
            h.context
                .svm
                .minimum_balance_for_rent_exemption(TOKEN_ACCOUNT_LEN)
        } else {
            0
        };
    let (mark, decimals) = h.sol_mark_and_decimals();
    let scale = 10i128.pow(u32::from(decimals.unsigned_abs()));
    let (numerator, denominator) = if decimals >= 0 {
        (i128::from(rent) * i128::from(mark) * scale, 1_000_000_000i128)
    } else {
        (i128::from(rent) * i128::from(mark), 1_000_000_000 * scale)
    };
    let cents = (numerator + denominator * 10_000 - 1) / (denominator * 10_000);
    (cents as i64 + 1) * 10_000
}

#[test]
fn the_first_deposit_pays_the_accounts_rent_at_the_sol_price_and_later_ones_do_not() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let users = [alias];
    let setup_fee = expected_setup_fee(&h, false);
    assert!(setup_fee > 10_000);

    let first = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![first], "payer", "first-deposit");
    let state = h.user_state(&alias);
    assert_eq!(state.collateral, DEPOSIT as i64 - DEPOSIT_FEE - setup_fee);
    assert_eq!((state.setup_pending, state.rent_paid), (0, 1));
    assert_eq!(h.pool_state().protocol_fees, DEPOSIT_FEE + setup_fee);
    assert_eq!(h.equity_gap(&users, &["BTC"]), 0);

    let second = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![second], "payer", "second-deposit");
    assert_eq!(
        h.user_state(&alias).collateral,
        2 * DEPOSIT as i64 - 2 * DEPOSIT_FEE - setup_fee
    );

    let order = h.order(alias, BTC, "BTC", true, 5, false);
    let fees_before = h.pool_state().protocol_fees;
    h.context.send_instructions(order, "payer", "order");
    assert_eq!(h.pool_state().protocol_fees, fees_before + ORDER_FEE);
    assert_eq!(h.equity_gap(&users, &["BTC"]), 0);

    let (collateral, fees_before) = (h.user_state(&alias).collateral, h.pool_state().protocol_fees);
    let usdc_before = h.context.token_amount(&usdc);
    let amount = DEPOSIT / 10;
    let withdraw = h.withdraw(alias, user, usdc, amount);
    h.context.send_instructions(vec![withdraw], "payer", "withdraw");
    assert_eq!(h.context.token_amount(&usdc), usdc_before + amount);
    assert_eq!(
        h.user_state(&alias).collateral,
        collateral - amount as i64 - WITHDRAW_FEE
    );
    assert_eq!(h.pool_state().protocol_fees, fees_before + WITHDRAW_FEE);
    assert_eq!(h.pool_state().total_collateral, h.user_state(&alias).collateral);
    assert_eq!(h.equity_gap(&users, &["BTC"]), 0);
}

#[test]
fn the_setup_fee_covers_the_usdc_account_too_when_the_pool_holds_its_close_authority() {
    let (mut h, _, alias, usdc) = setup();
    h.lock_close_authority(&usdc);
    let setup_fee = expected_setup_fee(&h, true);
    assert!(setup_fee > expected_setup_fee(&h, false));
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    assert_eq!(
        h.user_state(&alias).collateral,
        DEPOSIT as i64 - DEPOSIT_FEE - setup_fee
    );
}

#[test]
fn a_stale_sol_price_holds_first_deposits_only() {
    let (mut h, payer, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let paid = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![paid], "payer", "first-deposit");
    let newcomer = h.context.actor_pubkey("taker1");
    let newcomer_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker1", DEPOSIT);
    let open = h.open_user(newcomer, payer);
    h.context.send_instructions(vec![open], "payer", "open-newcomer");

    let slot = h.context.svm.get_sysvar::<solana_clock::Clock>().slot;
    h.context.svm.warp_to_slot(slot + 200);
    let again = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![again], "payer", "later-deposit-while-stale");
    let first = h.deposit(
        newcomer,
        user_pda(&h.program_id, &newcomer),
        newcomer_usdc,
        DEPOSIT,
    );
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![first], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::StaleMark));
}

#[test]
fn a_deposit_that_does_not_cover_its_fees_is_refused() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let fees = DEPOSIT_FEE + expected_setup_fee(&h, false);
    for amount in [1, fees as u64] {
        let tiny = h.deposit(alias, user, usdc, amount);
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![tiny], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, custom(0, PoolError::AmountBelowFee));
    }
    let enough = h.deposit(alias, user, usdc, fees as u64 + 1);
    h.context.send_instructions(vec![enough], "payer", "just-enough");
    assert_eq!(h.user_state(&alias).collateral, 1);
}

#[test]
fn a_withdrawal_must_leave_room_for_its_fee() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    let collateral = h.user_state(&alias).collateral;
    let all = h.withdraw(alias, user, usdc, collateral as u64);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![all], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::InsufficientMargin));
    let rest = h.withdraw(alias, user, usdc, (collateral - WITHDRAW_FEE) as u64);
    h.context
        .send_instructions(vec![rest], "payer", "withdraw-all-but-fee");
    assert_eq!(h.user_state(&alias).collateral, 0);
}

#[test]
fn only_the_admin_sets_fees_and_the_rent_receiver_within_bounds() {
    let (mut h, payer, alias, _) = setup();
    let refused = [
        (h.set_fees(alias, 0, 0, 0, 0), custom(0, PoolError::Unauthorized)),
        (
            h.set_rent_receiver(alias, alias),
            custom(0, PoolError::Unauthorized),
        ),
        (h.set_fees(payer, 50_001, 0, 0, 0), invalid()),
        (h.set_fees(payer, 0, 50_001, 0, 0), invalid()),
        (h.set_fees(payer, 0, 0, 50_001, 0), invalid()),
        (h.set_fees(payer, 0, 0, 0, 2), invalid()),
        (h.set_rent_receiver(payer, Pubkey::default()), invalid()),
    ];
    for (ix, expected) in refused {
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![ix], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, expected);
    }
    let max = h.set_fees(payer, 50_000, 50_000, 50_000, 0);
    let receiver = h.set_rent_receiver(payer, alias);
    h.context
        .send_instructions(vec![max, receiver], "payer", "max-fees");
    let pool = h.pool_state();
    assert_eq!(
        (
            pool.deposit_fee,
            pool.withdraw_fee,
            pool.order_fee,
            pool.charge_rent
        ),
        (50_000, 50_000, 50_000, 0)
    );
    assert_eq!(pool.rent_receiver, alias.to_bytes());
}

fn invalid() -> TransactionError {
    TransactionError::InstructionError(0, InstructionError::InvalidArgument)
}

#[test]
fn an_account_opened_before_this_upgrade_never_pays_the_setup_fee() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let mut account = h.context.svm.get_account(&user).unwrap();
    account.data[10] = 0;
    h.context.svm.set_account(user, account).unwrap();
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![deposit], "payer", "legacy-deposit");
    assert_eq!(h.user_state(&alias).collateral, DEPOSIT as i64 - DEPOSIT_FEE);
    assert_eq!(h.user_state(&alias).rent_paid, 0);
    assert_eq!(h.pool_state().protocol_fees, DEPOSIT_FEE);
}

#[test]
fn with_rent_charging_off_the_first_deposit_pays_only_the_deposit_fee() {
    let (mut h, payer, alias, usdc) = setup();
    let off = h.set_fees(
        payer,
        DEPOSIT_FEE as u64,
        WITHDRAW_FEE as u64,
        ORDER_FEE as u64,
        0,
    );
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), usdc, DEPOSIT);
    h.context
        .send_instructions(vec![off, deposit], "payer", "rent-off");
    let state = h.user_state(&alias);
    assert_eq!(state.collateral, DEPOSIT as i64 - DEPOSIT_FEE);
    assert_eq!((state.setup_pending, state.rent_paid), (0, 0));
}
