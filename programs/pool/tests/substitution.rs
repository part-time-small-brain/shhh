mod common;

use common::{DEPOSIT, Harness, user_pda, with_account};
use phoenix_rise_litesvm_test::parse_pubkey;
use pool::PoolError;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError;
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const BTC: u8 = 0;
const SOL: u8 = 1;
const INVALID: InstructionError = InstructionError::Custom(PoolError::InvalidAccount as u32);

struct Setup {
    h: Harness,
    alias: Pubkey,
    alias_usdc: Pubkey,
}

fn setup() -> Setup {
    let mut h = Harness::new();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker0");
    let alias_usdc = parse_pubkey(&h.context.actor("taker0").fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor("taker0", 10 * DEPOSIT);
    let init = h.init_pool(payer, u64::MAX, u64::MAX);
    let btc = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
    let sol = h.add_market(payer, SOL, "SOL", 2_000, 1_000);
    let open = h.open_user(alias, payer);
    h.context
        .send_instructions(vec![init, btc, sol, open], "payer", "init");
    h.prime_market();
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![deposit], "payer", "deposit");
    Setup { h, alias, alias_usdc }
}

fn rejects(h: &mut Harness, ixs: Vec<Instruction>, at: u8, expected: InstructionError, case: &str) {
    let before = (h.pool_state().total_collateral, h.pool_trader_collateral());
    let err = h
        .context
        .try_send_instructions_with_metadata(ixs, "payer")
        .unwrap_err()
        .err;
    assert_eq!(err, TransactionError::InstructionError(at, expected), "{case}");
    assert_eq!(
        before,
        (h.pool_state().total_collateral, h.pool_trader_collateral()),
        "{case}"
    );
}

fn forged_user(h: &mut Harness, alias: &Pubkey) -> Pubkey {
    let mut account = h
        .context
        .svm
        .get_account(&user_pda(&h.program_id, alias))
        .unwrap();
    account.owner = Pubkey::new_unique();
    let key = Pubkey::new_unique();
    h.context.svm.set_account(key, account).unwrap();
    key
}

fn money_impostors(h: &mut Harness, alias: &Pubkey) -> Vec<(&'static str, usize, Pubkey, InstructionError)> {
    let pool = h.pool;
    let usdc = h.context.fake_usdc_mint();
    let canonical = h.context.phoenix_collateral_mint();
    vec![
        ("user owned by another program", 1, forged_user(h, alias), INVALID),
        (
            "pool usdc of the canonical mint",
            4,
            h.token_account_at(&canonical, &pool),
            INVALID,
        ),
        (
            "pool usdc owned by the alias",
            4,
            h.token_account_at(&usdc, alias),
            INVALID,
        ),
        (
            "pool canonical account of the usdc mint",
            5,
            h.token_account_at(&usdc, &pool),
            INVALID,
        ),
        ("canonical mint swapped for usdc", 7, usdc, INVALID),
        (
            "ember program",
            8,
            Pubkey::new_unique(),
            InstructionError::IncorrectProgramId,
        ),
        ("ember state", 9, Pubkey::new_unique(), INVALID),
        ("ember vault", 10, Pubkey::new_unique(), INVALID),
        (
            "token program",
            11,
            Pubkey::new_unique(),
            InstructionError::IncorrectProgramId,
        ),
        (
            "phoenix program",
            12,
            Pubkey::new_unique(),
            InstructionError::IncorrectProgramId,
        ),
        ("global config", 14, Pubkey::new_unique(), INVALID),
        ("pool trader", 15, Pubkey::new_unique(), INVALID),
        ("global vault", 16, Pubkey::new_unique(), INVALID),
    ]
}

#[test]
fn deposit_rejects_every_substituted_account() {
    let Setup {
        mut h,
        alias,
        alias_usdc,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let mut impostors = money_impostors(&mut h, &alias);
    impostors.push(("perp asset map", 17, Pubkey::new_unique(), INVALID));
    for (case, index, key, expected) in impostors {
        let ix = with_account(h.deposit(alias, user, alias_usdc, DEPOSIT / 10), index, key);
        rejects(&mut h, vec![ix], 0, expected, case);
    }
}

#[test]
fn withdraw_rejects_every_substituted_account() {
    let Setup {
        mut h,
        alias,
        alias_usdc,
    } = setup();
    let user = user_pda(&h.program_id, &alias);
    let mut impostors = money_impostors(&mut h, &alias);
    impostors.push(("perp asset map", 17, Pubkey::new_unique(), INVALID));
    impostors.push(("withdraw queue", 18, Pubkey::new_unique(), INVALID));
    for (case, index, key, expected) in impostors {
        let ix = with_account(h.withdraw(alias, user, alias_usdc, DEPOSIT / 10), index, key);
        rejects(&mut h, vec![ix], 0, expected, case);
    }
}

#[test]
fn orders_reject_every_substituted_account() {
    let Setup { mut h, alias, .. } = setup();
    let sol_orderbook = parse_pubkey(&h.context.market("SOL").orderbook).unwrap();
    let cases = [
        (
            "user owned by another program",
            1,
            forged_user(&mut h, &alias),
            INVALID,
        ),
        ("pool trader", 3, Pubkey::new_unique(), INVALID),
        (
            "phoenix program",
            4,
            Pubkey::new_unique(),
            InstructionError::IncorrectProgramId,
        ),
        ("global config", 6, Pubkey::new_unique(), INVALID),
        ("perp asset map", 7, Pubkey::new_unique(), INVALID),
        ("another market's orderbook", 8, sol_orderbook, INVALID),
    ];
    for (case, index, key, expected) in cases {
        let mut ixs = h.order(alias, BTC, "BTC", true, 5, false);
        ixs[1] = with_account(ixs[1].clone(), index, key);
        rejects(&mut h, ixs, 1, expected, case);
    }
}

#[test]
fn liquidation_rejects_the_target_as_its_own_liquidator_and_a_borrowed_liquidator_account() {
    let Setup { mut h, alias, .. } = setup();
    let payer = h.context.signer_pubkey("payer");
    let keeper = h.context.actor_pubkey("taker1");
    let open = h.open_user(keeper, payer);
    h.context.send_instructions(vec![open], "payer", "open-keeper");

    let mut ixs = h.liquidate(keeper, alias, BTC, "BTC");
    ixs[1] = with_account(ixs[1].clone(), 1, user_pda(&h.program_id, &alias));
    rejects(
        &mut h,
        ixs,
        1,
        InstructionError::InvalidArgument,
        "liquidator account is the target",
    );

    let stranger = h.context.actor_pubkey("stopLossTaker");
    let open = h.open_user(stranger, payer);
    h.context.send_instructions(vec![open], "payer", "open-stranger");
    let mut ixs = h.liquidate(keeper, alias, BTC, "BTC");
    ixs[1] = with_account(ixs[1].clone(), 1, user_pda(&h.program_id, &stranger));
    rejects(
        &mut h,
        ixs,
        1,
        InstructionError::Custom(PoolError::Unauthorized as u32),
        "liquidator rewards go to someone else's account",
    );
}

#[test]
fn open_user_rejects_an_address_that_is_not_the_aliases_pda() {
    let Setup { mut h, .. } = setup();
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey("taker1");
    let other = h.context.actor_pubkey("stopLossTaker");
    let ix = with_account(h.open_user(alias, payer), 2, user_pda(&h.program_id, &other));
    rejects(
        &mut h,
        vec![ix],
        0,
        InstructionError::InvalidSeeds,
        "user pda of another alias",
    );
}
