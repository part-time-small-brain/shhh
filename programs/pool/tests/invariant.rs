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

fn check(h: &Harness, users: &[(Pubkey, &str)], step: usize) {
    let mark = h.mark("BTC");
    let cumulative = h.cumulative_funding("BTC");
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
        .map(|(alias, _)| h.user_equity(alias, mark, cumulative))
        .sum::<i128>()
        + i128::from(pool.insurance)
        + i128::from(pool.protocol_fees)
        + h.insurance_equity(0, mark, cumulative);
    assert_eq!(
        h.pool_trader_equity(mark, cumulative),
        owed,
        "step {step}: pool equity must equal what it owes"
    );
}

#[test]
fn random_sequences_keep_the_pool_solvent() {
    let mut liquidations = 0;
    let mut orders = 0;
    let mut adls = 0;
    for seed in 1..=8u64 {
        let mut rng = Lcg(seed);
        let mut h = Harness::new();
        let payer = h.context.signer_pubkey("payer");
        let init = h.init_pool(payer, u64::MAX, u64::MAX);
        let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
        let fee = h.set_fee(payer, 5);
        h.context
            .send_instructions(vec![init, market, fee], "payer", "init");
        h.prime_market();
        let users = [
            (funded(&mut h, "taker0"), "taker0"),
            (funded(&mut h, "taker1"), "taker1"),
        ];

        let mut landed = [0u32; 9];
        for step in 0..30 {
            let (alias, actor) = users[rng.next(2) as usize];
            let other = users.iter().find(|(a, _)| *a != alias).unwrap().0;
            let kind = rng.next(9) as usize;
            let tx = match kind {
                0 | 1 => h.order(alias, BTC, "BTC", rng.next(2) == 0, 1 + rng.next(480), false),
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
                8 => {
                    let base = h.pool_trader_base();
                    if base == 0 {
                        continue;
                    }
                    let lots = 1 + rng.next(base.unsigned_abs());
                    let delta = if base > 0 { -(lots as i64) } else { lots as i64 };
                    let price = h.mark("BTC") as u64;
                    h.simulate_phoenix_close("BTC", delta, lots * price);
                    vec![h.reconcile()]
                }
                7 => {
                    let usdc = parse_pubkey(&h.context.actor(actor).fake_usdc_token_account).unwrap();
                    vec![h.fund_insurance(alias, usdc, 1 + rng.next(DEPOSIT / 20))]
                }
                5 => {
                    h.bump_funding("BTC", rng.next(2_001) as i64 - 1_000);
                    landed[kind] += 1;
                    check(&h, &users, step);
                    continue;
                }
                _ => {
                    let price = if rng.next(3) == 0 {
                        75_000.0 + rng.next(50_000) as f64
                    } else {
                        97_000.0 + rng.next(6_000) as f64
                    };
                    h.context.move_market_price_usd("BTC", price);
                    h.context.send_fixture_transaction("orderbookPlaceLevels");
                    h.liquidate(other, alias, BTC, "BTC")
                }
            };
            if h.context.try_send_instructions_with_metadata(tx, "payer").is_ok() {
                landed[kind] += 1;
            }
            check(&h, &users, step);
        }
        h.context.move_market_price_usd("BTC", 100_000.0);
        h.context.send_fixture_transaction("orderbookPlaceLevels");
        for (alias, _) in users {
            for lots in [450, 300, 150] {
                let open = h.order(alias, BTC, "BTC", true, lots, false);
                if h.context
                    .try_send_instructions_with_metadata(open, "payer")
                    .is_ok()
                {
                    break;
                }
            }
        }
        h.context.move_market_price_usd("BTC", 70_000.0);
        h.context.send_fixture_transaction("orderbookPlaceLevels");
        for (alias, _) in users {
            let other = users.iter().find(|(a, _)| *a != alias).unwrap().0;
            let ix = h.liquidate(other, alias, BTC, "BTC");
            if h.context.try_send_instructions_with_metadata(ix, "payer").is_ok() {
                landed[6] += 1;
            }
            check(&h, &users, 30);
        }
        eprintln!(
            "seed {seed} landed [open, open, reduce, deposit, withdraw, funding, liquidate, insurance, adl] = {landed:?}"
        );
        orders += landed[0] + landed[1] + landed[2];
        adls += landed[8];
        liquidations += landed[6];
    }
    assert!(liquidations > 0, "no liquidation landed in any seed");
    assert!(orders >= 40, "too few orders landed: {orders}");
    assert!(adls > 0, "no simulated ADL landed");
}
