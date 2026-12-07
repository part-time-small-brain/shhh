mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use pool::state::ABANDONED_AFTER_SLOTS;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const WITHDRAW_FEE: i64 = 20_000;

fn custom(error: PoolError) -> TransactionError {
    TransactionError::InstructionError(0, InstructionError::Custom(error as u32))
}

struct Setup {
    h: Harness,
    alias: Pubkey,
    usdc: Pubkey,
    receiver: Pubkey,
}

fn setup() -> Setup {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let receiver = Pubkey::new_unique();
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    let fees = h.set_fees(payer, 10_000, WITHDRAW_FEE as u64, 0, 1);
    let rent_receiver = h.set_rent_receiver(payer, receiver);
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, market, fees, rent_receiver, open], "payer", "init");
    h.prime_market();
    Setup {
        h,
        alias,
        usdc,
        receiver,
    }
}

fn lamports(h: &Harness, key: &Pubkey) -> u64 {
    h.context
        .svm
        .get_account(key)
        .map_or(0, |account| account.lamports)
}

fn closed(h: &Harness, key: &Pubkey) -> bool {
    h.context
        .svm
        .get_account(key)
        .is_none_or(|account| account.lamports == 0)
}

fn empty(h: &mut Harness, alias: Pubkey, usdc: Pubkey) {
    let user = user_pda(&h.program_id, &alias);
    let collateral = h.user_state(&alias).collateral;
    let out = h.withdraw(alias, user, usdc, (collateral - WITHDRAW_FEE) as u64);
    h.context
        .send_instructions(vec![out], "payer", "withdraw-everything");
}

#[test]
fn an_owner_who_paid_the_setup_fee_gets_the_rent_back_and_can_open_again() {
    let Setup {
        mut h, alias, usdc, ..
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    empty(&mut h, alias, usdc);

    let rent = lamports(&h, &user);
    let before = lamports(&h, &alias);
    let close = h.close_account(alias, alias, alias, usdc);
    h.context.send_instructions(vec![close], "payer", "close");
    assert!(closed(&h, &user));
    assert_eq!(lamports(&h, &alias), before + rent);
    assert!(h.context.token_amount(&usdc) > 0);

    let payer = h.context.signer_pubkey("payer");
    let reopen = h.open_user(alias, payer);
    h.context.send_instructions(vec![reopen], "payer", "reopen");
    assert_eq!(h.user_state(&alias).setup_pending, 1);
}

fn leave(h: &mut Harness, alias: Pubkey, usdc: Pubkey, left: i64) {
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    let collateral = h.user_state(&alias).collateral;
    let out = h.withdraw(alias, user, usdc, (collateral - WITHDRAW_FEE - left) as u64);
    h.context
        .send_instructions(vec![out], "payer", "withdraw-down-to");
    assert_eq!(h.user_state(&alias).collateral, left);
}

#[test]
fn collateral_too_small_to_withdraw_goes_to_insurance_when_the_owner_closes() {
    let Setup {
        mut h, alias, usdc, ..
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    leave(&mut h, alias, usdc, WITHDRAW_FEE);
    let stuck = h.withdraw(alias, user, usdc, 1);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![stuck], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::InsufficientMargin));

    let before = h.pool_state();
    let rent = lamports(&h, &user);
    let owner = lamports(&h, &alias);
    let close = h.close_account(alias, alias, alias, usdc);
    h.context
        .send_instructions(vec![close], "payer", "close-with-dust");
    let after = h.pool_state();
    assert!(closed(&h, &user));
    assert_eq!(lamports(&h, &alias), owner + rent);
    assert_eq!(after.insurance, before.insurance + WITHDRAW_FEE);
    assert_eq!(after.protocol_fees, before.protocol_fees);
    assert_eq!(after.total_collateral, before.total_collateral - WITHDRAW_FEE);
    assert_eq!(h.equity_gap(&[], &["BTC"]), 0);
}

#[test]
fn a_stranger_never_closes_an_abandoned_account_that_holds_any_collateral() {
    let Setup {
        mut h,
        alias,
        usdc,
        receiver,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let mut state = h.context.svm.get_account(&user).unwrap();
    state.data[48..56].copy_from_slice(&1i64.to_le_bytes());
    h.context.svm.set_account(user, state).unwrap();
    assert_eq!(h.user_state(&alias).setup_pending, 1);
    let created = h.user_state(&alias).created_slot;
    h.context.svm.warp_to_slot(created + ABANDONED_AFTER_SLOTS);
    let stranger = h.context.actor_pubkey("taker1");
    let close = h.close_account(stranger, alias, receiver, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![close], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::Unauthorized));
}

#[test]
fn collateral_one_atom_above_the_withdraw_fee_must_be_withdrawn_first() {
    let Setup {
        mut h, alias, usdc, ..
    } = setup();
    leave(&mut h, alias, usdc, WITHDRAW_FEE + 1);
    let close = h.close_account(alias, alias, alias, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![close], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::AccountNotEmpty));
}

#[test]
fn rent_the_sponsor_paid_goes_back_to_the_rent_receiver_with_an_empty_locked_usdc_account() {
    let Setup {
        mut h,
        alias,
        usdc,
        receiver,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let mut account = h.context.svm.get_account(&usdc).unwrap();
    account.data[64..72].copy_from_slice(&0u64.to_le_bytes());
    h.context.svm.set_account(usdc, account).unwrap();
    h.lock_close_authority(&usdc);
    let rent = lamports(&h, &user) + lamports(&h, &usdc);

    let to_owner = h.close_account(alias, alias, alias, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![to_owner], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::InvalidAccount));

    let close = h.close_account(alias, alias, receiver, usdc);
    h.context.send_instructions(vec![close], "payer", "close-unpaid");
    assert!(closed(&h, &user));
    assert!(closed(&h, &usdc));
    assert_eq!(lamports(&h, &receiver), rent);
}

#[test]
fn an_account_with_collateral_or_a_position_cannot_close() {
    let Setup {
        mut h, alias, usdc, ..
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    let with_collateral = h.close_account(alias, alias, alias, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![with_collateral], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::AccountNotEmpty));

    let open = h.order(alias, BTC, "BTC", true, 5, false);
    h.context.send_instructions(open, "payer", "open");
    let mut state = h.context.svm.get_account(&user).unwrap();
    state.data[48..56].copy_from_slice(&0i64.to_le_bytes());
    h.context.svm.set_account(user, state).unwrap();
    let with_position = h.close_account(alias, alias, alias, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![with_position], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::AccountNotEmpty));
}

#[test]
fn anyone_closes_an_account_that_never_deposited_but_only_after_seven_days() {
    let Setup {
        mut h,
        alias,
        usdc,
        receiver,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let stranger = h.context.actor_pubkey("taker1");
    let early = h.close_account(stranger, alias, receiver, usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![early], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::Unauthorized));

    let created = h.user_state(&alias).created_slot;
    assert!(created > 0);
    h.context.svm.warp_to_slot(created + ABANDONED_AFTER_SLOTS);
    let late = h.close_account(stranger, alias, receiver, usdc);
    h.context
        .send_instructions(vec![late], "payer", "close-abandoned");
    assert!(closed(&h, &user));
    assert!(lamports(&h, &receiver) > 0);
}

#[test]
fn a_stranger_never_closes_an_account_that_has_deposited() {
    let Setup {
        mut h,
        alias,
        usdc,
        receiver,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    empty(&mut h, alias, usdc);
    let created = h.user_state(&alias).created_slot;
    h.context.svm.warp_to_slot(created + 10 * ABANDONED_AFTER_SLOTS);
    let stranger = h.context.actor_pubkey("taker1");
    for destination in [receiver, alias] {
        let close = h.close_account(stranger, alias, destination, usdc);
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![close], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, custom(PoolError::Unauthorized));
    }
}

#[test]
fn closing_refuses_another_owners_usdc_account_and_a_pool_without_a_rent_receiver() {
    let Setup {
        mut h,
        alias,
        receiver,
        ..
    } = setup();
    let other_usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    let foreign = h.close_account(alias, alias, receiver, other_usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![foreign], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::InvalidAccount));

    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, open], "payer", "init-no-receiver");
    let close = h.close_account(alias, alias, Pubkey::default(), usdc);
    let err = h
        .context
        .try_send_instructions_with_metadata(vec![close], "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, custom(PoolError::InvalidAccount));
}

#[test]
fn an_abandoned_account_closes_with_its_empty_locked_usdc_account_or_without_one() {
    for with_usdc_account in [true, false] {
        let Setup {
            mut h,
            alias,
            usdc,
            receiver,
        } = setup();
        let user = user_pda(&h.program_id, &alias);
        let usdc = if with_usdc_account {
            let locked = h.token_account_at(&h.context.fake_usdc_mint(), &alias);
            h.lock_close_authority(&locked);
            locked
        } else {
            let _ = usdc;
            Pubkey::new_unique()
        };
        let rent = lamports(&h, &user) + lamports(&h, &usdc);
        let created = h.user_state(&alias).created_slot;
        h.context.svm.warp_to_slot(created + ABANDONED_AFTER_SLOTS);
        let stranger = h.context.actor_pubkey("taker1");
        let close = h.close_account(stranger, alias, receiver, usdc);
        h.context
            .send_instructions(vec![close], "payer", "close-abandoned");
        assert!(closed(&h, &user));
        assert!(closed(&h, &usdc));
        assert_eq!(lamports(&h, &receiver), rent);
    }
}

#[test]
fn an_owner_who_paid_only_the_account_rent_never_gets_the_sponsors_usdc_account_rent() {
    let Setup {
        mut h, alias, usdc, ..
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context
        .send_instructions(vec![deposit], "payer", "deposit-from-unlocked");
    assert_eq!(h.user_state(&alias).rent_paid, 1);
    empty(&mut h, alias, usdc);
    let sponsored = h.token_account_at(&h.context.fake_usdc_mint(), &alias);
    h.lock_close_authority(&sponsored);
    let rent = lamports(&h, &user);
    let before = lamports(&h, &alias);
    let close = h.close_account(alias, alias, alias, sponsored);
    h.context.send_instructions(vec![close], "payer", "close");
    assert!(closed(&h, &user));
    assert!(!closed(&h, &sponsored));
    assert_eq!(lamports(&h, &alias), before + rent);
}

#[test]
fn an_owner_who_paid_their_own_rent_pays_no_setup_fee_and_only_they_can_close() {
    let Setup {
        mut h,
        usdc: _,
        receiver,
        ..
    } = setup();
    let alias = h.context.actor_pubkey("taker1");
    let usdc = parse_pubkey(&h.context.actor("taker1").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker1", DEPOSIT);
    h.context.svm.airdrop(&alias, 1_000_000_000).unwrap();
    let open = h.open_user(alias, alias);
    h.context.send_instructions(vec![open], "payer", "self-paid-open");
    let user = user_pda(&h.program_id, &alias);
    assert_eq!(h.user_state(&alias).rent_paid, 1);

    let created = h.user_state(&alias).created_slot;
    h.context.svm.warp_to_slot(created + ABANDONED_AFTER_SLOTS);
    let stranger = h.context.actor_pubkey("taker0");
    for destination in [receiver, alias] {
        let close = h.close_account(stranger, alias, destination, usdc);
        let err = h
            .context
            .try_send_instructions_with_metadata(vec![close], "payer")
            .unwrap_err()
            .err;
        assert_eq!(err, custom(PoolError::Unauthorized));
    }

    h.prime_market();
    let deposit = h.deposit(alias, user, usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    assert_eq!(h.user_state(&alias).collateral, DEPOSIT as i64 - 10_000);
    empty(&mut h, alias, usdc);
    let rent = lamports(&h, &user);
    let before = lamports(&h, &alias);
    let close = h.close_account(alias, alias, alias, usdc);
    h.context.send_instructions(vec![close], "payer", "owner-close");
    assert_eq!(lamports(&h, &alias), before + rent);
}
