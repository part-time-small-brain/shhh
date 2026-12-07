mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const DEPOSIT_FEE: i64 = 10_000;
const WITHDRAW_FEE: i64 = 20_000;
const ORDER_FEE: i64 = 5_000;
const SETUP_FEE: i64 = 1_000_000;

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
        SETUP_FEE as u64,
    );
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, market, fees, open], "payer", "init");
    h.prime_market();
    (h, payer, alias, usdc)
}

#[test]
fn flat_fees_move_collateral_into_protocol_fees_and_keep_the_pool_exact() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    let users = [alias];

    let first = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![first], "payer", "first-deposit");
    assert_eq!(
        h.user_state(&alias).collateral,
        DEPOSIT as i64 - DEPOSIT_FEE - SETUP_FEE
    );
    assert_eq!(h.user_state(&alias).setup_pending, 0);
    assert_eq!(h.pool_state().protocol_fees, DEPOSIT_FEE + SETUP_FEE);
    assert_eq!(h.equity_gap(&users, &["BTC"]), 0);

    let second = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![second], "payer", "second-deposit");
    assert_eq!(
        h.user_state(&alias).collateral,
        2 * DEPOSIT as i64 - 2 * DEPOSIT_FEE - SETUP_FEE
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
fn a_deposit_that_does_not_cover_its_fees_is_refused() {
    let (mut h, _, alias, usdc) = setup();
    let user = user_pda(&h.program_id, &alias);
    for amount in [1, (DEPOSIT_FEE + SETUP_FEE) as u64] {
        let tiny = h.deposit(alias, user, usdc, amount);
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![tiny], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, custom(0, PoolError::AmountBelowFee));
    }
    let enough = h.deposit(alias, user, usdc, (DEPOSIT_FEE + SETUP_FEE + 1) as u64);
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
fn only_the_admin_sets_fees_and_never_above_the_ceilings() {
    let (mut h, payer, alias, _) = setup();
    let stranger = h.set_fees(alias, 0, 0, 0, 0);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![stranger], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(0, PoolError::Unauthorized));
    for (deposit, withdraw, order, setup) in [
        (50_001, 0, 0, 0),
        (0, 50_001, 0, 0),
        (0, 0, 50_001, 0),
        (0, 0, 0, 2_000_001),
    ] {
        let high = h.set_fees(payer, deposit, withdraw, order, setup);
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![high], "payer")
            .unwrap_err()
            .err;
        assert_eq!(
            err,
            TransactionError::InstructionError(0, InstructionError::InvalidArgument)
        );
    }
    let max = h.set_fees(payer, 50_000, 50_000, 50_000, 2_000_000);
    h.context.send_instructions(vec![max], "payer", "max-fees");
    let pool = h.pool_state();
    assert_eq!(
        (
            pool.deposit_fee,
            pool.withdraw_fee,
            pool.order_fee,
            pool.setup_fee
        ),
        (50_000, 50_000, 50_000, 2_000_000)
    );
}

#[test]
fn accounts_that_deposited_before_a_setup_fee_existed_never_pay_it() {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let open = h.open_user(alias, payer);
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![init, open, deposit], "payer", "before-fees");
    let fees = h.set_fees(payer, 0, 0, 0, SETUP_FEE as u64);
    h.context.send_instructions(vec![fees], "payer", "setup-fee-on");
    let again = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![again], "payer", "deposit-again");
    assert_eq!(h.user_state(&alias).collateral, 2 * DEPOSIT as i64);
    assert_eq!(h.pool_state().protocol_fees, 0);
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
    assert_eq!(h.pool_state().protocol_fees, DEPOSIT_FEE);
}
