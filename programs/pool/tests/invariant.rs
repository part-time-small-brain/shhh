mod common;

use common::{DEPOSIT, Harness, user_pda};
use phoenix_rise_litesvm_test::parse_pubkey;
use solana_pubkey::Pubkey;

const BTC: u8 = 0;
const SOL: u8 = 1;
const WITHDRAW_FEE: u64 = 20_000;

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
    let pool = h.pool_state();
    let collateral: i64 = users
        .iter()
        .map(|(alias, _)| h.user_state(alias).collateral)
        .sum();
    assert_eq!(
        pool.total_collateral, collateral,
        "step {step}: total_collateral bookkeeping"
    );
    let aliases: Vec<Pubkey> = users.iter().map(|(alias, _)| *alias).collect();
    assert_eq!(
        h.equity_gap(&aliases, &["BTC", "SOL"]),
        0,
        "step {step}: pool equity must equal what it owes"
    );
}

#[test]
fn random_sequences_keep_the_pool_solvent() {
    let mut liquidations = 0;
    let mut orders = 0;
    let mut adls = 0;
    let mut closes = 0;
    for seed in 1..=8u64 {
        let mut rng = Lcg(seed);
        let mut h = Harness::new();
        let payer = h.context.signer_pubkey("payer");
        let init = h.init_pool(payer, u64::MAX, u64::MAX);
        let market = h.add_market(payer, BTC, "BTC", 2_000, 1_000);
        let sol = h.add_market(payer, SOL, "SOL", 2_000, 1_000);
        let fee = h.set_fee(payer, 5);
        let flat = h.set_fees(payer, 10_000, WITHDRAW_FEE, 5_000, 1_000_000);
        h.context
            .send_instructions(vec![init, market, sol, fee, flat], "payer", "init");
        h.prime_market();
        let users = [
            (funded(&mut h, "taker0"), "taker0"),
            (funded(&mut h, "taker1"), "taker1"),
        ];

        let mut landed = [0u32; 10];
        for step in 0..30 {
            let (alias, actor) = users[rng.next(2) as usize];
            let other = users.iter().find(|(a, _)| *a != alias).unwrap().0;
            let kind = rng.next(10) as usize;
            let mut withdrawn = None;
            let tx = match kind {
                0 => h.order(alias, BTC, "BTC", rng.next(2) == 0, 1 + rng.next(480), false),
                1 => h.order(alias, SOL, "SOL", rng.next(2) == 0, 1 + rng.next(1_500), false),
                2 => {
                    let user = h.user_state(&alias);
                    let Some(open) = user.positions.iter().find(|position| position.base_lots != 0) else {
                        continue;
                    };
                    let (index, symbol) = if open.market_index == BTC {
                        (BTC, "BTC")
                    } else {
                        (SOL, "SOL")
                    };
                    h.order(
                        alias,
                        index,
                        symbol,
                        open.base_lots < 0,
                        1 + rng.next(open.base_lots.unsigned_abs()),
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
                    let amount = 1 + rng.next(DEPOSIT / 4);
                    withdrawn = Some(amount);
                    vec![h.withdraw(alias, user_pda(&h.program_id, &alias), usdc, amount)]
                }
                8 => {
                    let users_btc: i64 = users
                        .iter()
                        .flat_map(|(alias, _)| h.user_state(alias).positions)
                        .filter(|position| position.base_lots != 0 && position.market_index == BTC)
                        .map(|position| position.base_lots)
                        .sum();
                    let base = users_btc + h.pool_state().books[0].insurance.base_lots;
                    if base == 0 {
                        continue;
                    }
                    let lots = 1 + rng.next(base.unsigned_abs());
                    let delta = if base > 0 { -(lots as i64) } else { lots as i64 };
                    let price = h.mark("BTC") as u64;
                    h.simulate_phoenix_close("BTC", delta, lots * price);
                    vec![h.reconcile()]
                }
                9 => {
                    if h.pool_state().books[0].insurance.base_lots == 0 {
                        continue;
                    }
                    h.close_insurance(alias, BTC, "BTC")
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
            let insurance_before = h.insurance_total(&["BTC", "SOL"]);
            let collateral_before = h.user_state(&alias).collateral;
            let result = h.context.try_send_instructions_with_metadata(tx, "payer");
            if result.is_ok() {
                landed[kind] += 1;
                if kind <= 4 {
                    let haircut = withdrawn.map_or(0, |amount| {
                        i128::from(collateral_before - h.user_state(&alias).collateral)
                            - i128::from(amount)
                            - i128::from(WITHDRAW_FEE)
                    });
                    assert!(
                        haircut >= 0,
                        "step {step}: a withdrawal paid more than it debited"
                    );
                    assert_eq!(
                        h.insurance_total(&["BTC", "SOL"]),
                        insurance_before + haircut,
                        "step {step} kind {kind}: own instruction left a residual"
                    );
                }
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
            "seed {seed} landed [btc, sol, reduce, deposit, withdraw, funding, liquidate, insurance, adl, close_insurance] = {landed:?}"
        );
        orders += landed[0] + landed[1] + landed[2];
        adls += landed[8];
        closes += landed[9];
        liquidations += landed[6];
    }
    assert!(liquidations > 0, "no liquidation landed in any seed");
    assert!(orders >= 40, "too few orders landed: {orders}");
    assert!(adls > 0, "no simulated ADL landed");
    assert!(closes > 0, "no insurance close landed");
}
