mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use solana_pubkey::Pubkey;

const BTC: u8 = 0;

struct Lcg(u64);

impl Lcg {
    fn next(&mut self, bound: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % bound
    }
}

fn funded(h: &mut Harness, actor: &str) -> Pubkey {
    let payer = h.context.signer_pubkey("payer");
    let alias = h.context.actor_pubkey(actor);
    let alias_usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
    h.context.airdrop_usdc_to_actor(actor, 4 * DEPOSIT);
    let open = h.open_user(alias, payer);
    let deposit = h.deposit(alias, user_pda(&h.program_id, &alias), alias_usdc, DEPOSIT);
    h.context.send_instructions(vec![open, deposit], "payer", "fund");
    alias
}

fn check(h: &Harness, users: &[(Pubkey, &str)], step: usize, ops: i128) {
    let mark = h.mark("BTC");
    let pool = h.pool_state();
    let collateral: i64 = users
        .iter()
        .map(|(alias, _)| h.user_state(alias).collateral)
        .sum();
    assert_eq!(
        pool.total_collateral, collateral,
        "step {step}: total_collateral bookkeeping"
    );
    let owed: i128 = users
        .iter()
        .map(|(alias, _)| h.user_equity(alias, mark))
        .sum::<i128>()
        + i128::from(pool.insurance);
    let held = h.pool_trader_equity(mark);
    assert!(held - owed >= -ops, "step {step}: pool holds {held}, owes {owed}");
}

#[test]
fn random_sequences_keep_the_pool_solvent() {
    for seed in 1..=4u64 {
        let mut rng = Lcg(seed);
        let mut h = Harness::new();
        let payer = h.context.signer_pubkey("payer");
        let init = h.init_pool(payer, u64::MAX, u64::MAX);
        let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
        h.context.send_instructions(vec![init, market], "payer", "init");
        h.prime_market();
        let users = [
            (funded(&mut h, "taker0"), "taker0"),
            (funded(&mut h, "taker1"), "taker1"),
        ];

        let mut landed = [0u32; 6];
        for step in 0..30 {
            let (alias, actor) = users[rng.next(2) as usize];
            let other = users.iter().find(|(a, _)| *a != alias).unwrap().0;
            let kind = rng.next(6) as usize;
            let tx = match kind {
                0 | 1 => h.order(alias, BTC, "BTC", rng.next(2) == 0, 1 + rng.next(150), false),
                2 => {
                    let open = h.user_state(&alias).positions[0].base_lots;
                    if open == 0 {
                        continue;
                    }
                    h.order(
                        alias,
                        BTC,
                        "BTC",
                        open < 0,
                        1 + rng.next(open.unsigned_abs()),
                        true,
                    )
                }
                3 => {
                    let usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
                    vec![h.deposit(
                        alias,
                        user_pda(&h.program_id, &alias),
                        usdc,
                        1 + rng.next(DEPOSIT / 4),
                    )]
                }
                4 => {
                    let usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
                    vec![h.withdraw(
                        alias,
                        user_pda(&h.program_id, &alias),
                        usdc,
                        1 + rng.next(DEPOSIT / 4),
                    )]
                }
                _ => {
                    let price = 90_000.0 + rng.next(20_000) as f64;
                    h.context.move_market_price_usd("BTC", price);
                    h.liquidate(other, alias, BTC, "BTC")
                }
            };
            if h.context.try_send_instructions_with_metadata(tx, "payer").is_ok() {
                landed[kind] += 1;
            }
            check(&h, &users, step, 4 * (step as i128 + 1));
        }
        eprintln!("seed {seed} landed [open, open, reduce, deposit, withdraw, liquidate] = {landed:?}");
        assert!(
            landed[0] + landed[1] + landed[2] >= 5,
            "seed {seed}: too few orders landed"
        );
    }
}
