#![allow(dead_code)]

use std::path::PathBuf;

use borsh::{BorshSerialize, to_vec};
use phoenix_rise::accounts::owned::Trader;
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::constants::{
    EMBER_PROGRAM_ID, PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_LOG_AUTHORITY, PHOENIX_PROGRAM_ID,
    SPL_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, compute_discriminant,
};
use phoenix_rise::ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
use phoenix_rise_litesvm_test::{
    SdkLocalnetContext, SdkLocalnetProgram, default_sdk_localnet_fixture, find_sdk_localnet_program_paths,
    parse_pubkey, parse_pubkeys,
};
use pool::state::{Account, POOL_SEED, Pool, USER_SEED, UserAccount};
use solana_account::Account as SolanaAccount;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

pub const DEPOSIT: u64 = 1_000_000_000;
pub const TEST_ADMIN: &str = "CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw";
pub const MAINNET_DEPOSIT_COOLDOWN_SLOTS: u64 = 0;
const DEPOSIT_COOLDOWN_OFFSET: usize = 512;

pub const MAINNET_WITHDRAWAL_FEE: u64 = 500_000;
const WITHDRAWAL_FEE_OFFSET: usize = 64;
const PERP_ASSET_MAP_FIRST_SYMBOL: usize = 48;
const PERP_ASSET_MAP_STRIDE: usize = 1584;

pub fn with_account(mut ix: Instruction, index: usize, key: Pubkey) -> Instruction {
    ix.accounts[index].pubkey = key;
    ix
}

pub fn set_withdrawal_fee(context: &mut SdkLocalnetContext, fee: u64) {
    let queue = parse_pubkey(&context.fixture.addresses.withdraw_queue).unwrap();
    let mut account = context.svm.get_account(&queue).unwrap();
    account.data[WITHDRAWAL_FEE_OFFSET..WITHDRAWAL_FEE_OFFSET + 8].copy_from_slice(&fee.to_le_bytes());
    context.svm.set_account(queue, account).unwrap();
}

pub fn set_deposit_cooldown(context: &mut SdkLocalnetContext, slots: u64) {
    let mut account = context.svm.get_account(&PHOENIX_GLOBAL_CONFIGURATION).unwrap();
    account.data[DEPOSIT_COOLDOWN_OFFSET..DEPOSIT_COOLDOWN_OFFSET + 8].copy_from_slice(&slots.to_le_bytes());
    context
        .svm
        .set_account(*PHOENIX_GLOBAL_CONFIGURATION, account)
        .unwrap();
}

pub struct Harness {
    pub context: SdkLocalnetContext,
    pub program_id: Pubkey,
    pub pool: Pubkey,
    pub pool_trader: Pubkey,
    pub pool_usdc: Pubkey,
    pub pool_phoenix: Pubkey,
}

fn pool_so() -> PathBuf {
    std::env::var("POOL_SO")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/pool.so"))
}

pub fn trader_pda(authority: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"trader", authority.as_ref(), &[0, 0]], &PHOENIX_PROGRAM_ID).0
}

pub fn user_pda(program_id: &Pubkey, alias: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[USER_SEED, alias.as_ref()], program_id).0
}

fn token_account(mint: &Pubkey, owner: &Pubkey) -> SolanaAccount {
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[108] = 1;
    SolanaAccount {
        lamports: 2_039_280,
        data,
        owner: SPL_TOKEN_PROGRAM_ID,
        executable: false,
        rent_epoch: 0,
    }
}

impl Harness {
    pub fn new() -> Self {
        let program_paths =
            find_sdk_localnet_program_paths().expect("Phoenix programs: set PHOENIX_MAINNET_BPF_PROGRAMS=1");
        let so = pool_so();
        assert!(
            so.exists(),
            "build the program first: cargo build-sbf --arch v3 (missing {})",
            so.display()
        );
        let fixture = default_sdk_localnet_fixture().expect("fixture");
        let program_id = Pubkey::new_from_array(pool::ID);
        let mut context = SdkLocalnetContext::new_with_programs(
            fixture,
            program_paths,
            [SdkLocalnetProgram::new(program_id, so)],
        );
        context.execute_setup();
        context.svm.warp_to_slot(200);
        set_deposit_cooldown(&mut context, MAINNET_DEPOSIT_COOLDOWN_SLOTS);
        set_withdrawal_fee(&mut context, MAINNET_WITHDRAWAL_FEE);

        let pool = Pubkey::find_program_address(&[POOL_SEED], &program_id).0;
        let pool_trader = trader_pda(&pool);
        let register = RegisterTraderParams::builder()
            .payer(context.signer_pubkey("payer"))
            .trader(pool)
            .trader_account(pool_trader)
            .max_positions(128)
            .trader_pda_index(0)
            .subaccount_index(0)
            .build()
            .expect("register params");
        let register = create_register_trader_ix(register).expect("register ix");
        context.send_instructions(vec![register.into()], "payer", "register-pool-trader");

        let pool_usdc = Pubkey::new_unique();
        let pool_phoenix = Pubkey::new_unique();
        context
            .svm
            .set_account(pool_usdc, token_account(&context.fake_usdc_mint(), &pool))
            .unwrap();
        context
            .svm
            .set_account(
                pool_phoenix,
                token_account(&context.phoenix_collateral_mint(), &pool),
            )
            .unwrap();

        Self {
            context,
            program_id,
            pool,
            pool_trader,
            pool_usdc,
            pool_phoenix,
        }
    }

    pub fn ix<A: BorshSerialize>(&self, name: &str, args: &A, accounts: Vec<AccountMeta>) -> Instruction {
        let mut data = compute_discriminant(&format!("global:{name}")).to_vec();
        data.extend(to_vec(args).unwrap());
        Instruction {
            program_id: self.program_id,
            accounts,
            data,
        }
    }

    pub fn init_pool(&self, admin: Pubkey, user_cap: u64, pool_cap: u64) -> Instruction {
        self.ix(
            "init_pool",
            &(user_cap, pool_cap),
            vec![
                AccountMeta::new(admin, true),
                AccountMeta::new(self.pool, false),
                AccountMeta::new_readonly(self.pool_trader, false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
            ],
        )
    }

    pub fn open_user(&self, alias: Pubkey, payer: Pubkey) -> Instruction {
        self.ix(
            "open_user",
            &(),
            vec![
                AccountMeta::new_readonly(alias, true),
                AccountMeta::new(payer, true),
                AccountMeta::new(user_pda(&self.program_id, &alias), false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
            ],
        )
    }

    fn tail(&self) -> (u8, u8, Vec<AccountMeta>) {
        let addresses = &self.context.fixture.addresses;
        let gti = parse_pubkeys(&addresses.global_trader_index);
        let atb = parse_pubkeys(&addresses.active_trader_buffer);
        let metas = gti
            .iter()
            .chain(atb.iter())
            .map(|key| AccountMeta::new(*key, false))
            .collect();
        (gti.len() as u8, atb.len() as u8, metas)
    }

    fn money_accounts(&self, alias: Pubkey, user: Pubkey, alias_usdc: Pubkey) -> Vec<AccountMeta> {
        let addresses = &self.context.fixture.addresses;
        vec![
            AccountMeta::new_readonly(alias, true),
            AccountMeta::new(user, false),
            AccountMeta::new(self.pool, false),
            AccountMeta::new(alias_usdc, false),
            AccountMeta::new(self.pool_usdc, false),
            AccountMeta::new(self.pool_phoenix, false),
            AccountMeta::new_readonly(self.context.fake_usdc_mint(), false),
            AccountMeta::new(self.context.phoenix_collateral_mint(), false),
            AccountMeta::new_readonly(EMBER_PROGRAM_ID, false),
            AccountMeta::new_readonly(parse_pubkey(&addresses.ember_state).unwrap(), false),
            AccountMeta::new(parse_pubkey(&addresses.ember_vault).unwrap(), false),
            AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new(self.pool_trader, false),
            AccountMeta::new(parse_pubkey(&addresses.global_vault).unwrap(), false),
            AccountMeta::new_readonly(parse_pubkey(&addresses.perp_asset_map).unwrap(), false),
        ]
    }

    pub fn deposit(&self, alias: Pubkey, user: Pubkey, alias_usdc: Pubkey, amount: u64) -> Instruction {
        let (gti, atb, tail) = self.tail();
        let mut accounts = self.money_accounts(alias, user, alias_usdc);
        accounts.extend(tail);
        self.ix("deposit", &(amount, gti, atb), accounts)
    }

    pub fn withdraw(&self, alias: Pubkey, user: Pubkey, destination: Pubkey, amount: u64) -> Instruction {
        let addresses = &self.context.fixture.addresses;
        let (gti, atb, tail) = self.tail();
        let mut accounts = self.money_accounts(alias, user, destination);
        accounts[17].is_writable = true;
        accounts.push(AccountMeta::new(
            parse_pubkey(&addresses.withdraw_queue).unwrap(),
            false,
        ));
        accounts.extend(tail);
        self.ix("withdraw", &(amount, gti, atb), accounts)
    }

    pub fn pool_state(&self) -> Pool {
        bytemuck::pod_read_unaligned(&self.context.account_data(&self.pool))
    }

    pub fn user_state(&self, alias: &Pubkey) -> UserAccount {
        let data = self.context.account_data(&user_pda(&self.program_id, alias));
        bytemuck::pod_read_unaligned(&data)
    }

    pub fn pool_trader_collateral(&self) -> i64 {
        let data = self.context.account_data(&self.pool_trader);
        TraderHeader::try_read_from_account_bytes(&data)
            .unwrap()
            .trader_state
            .quote_lot_collateral
            .as_inner()
    }

    pub fn user_discriminator_ok(&self, alias: &Pubkey) -> bool {
        self.context.account_data(&user_pda(&self.program_id, alias))[..8] == UserAccount::discriminator()
    }

    pub fn add_market(
        &self,
        admin: Pubkey,
        index: u8,
        symbol: &str,
        im_bps: u16,
        mm_bps: u16,
    ) -> Instruction {
        let market = self.context.market(symbol);
        let mut name = [0u8; 8];
        name[..symbol.len()].copy_from_slice(symbol.as_bytes());
        self.ix(
            "set_config",
            &(2u8, index, name, im_bps, mm_bps, 50u16),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
                AccountMeta::new_readonly(parse_pubkey(&market.orderbook).unwrap(), false),
            ],
        )
    }

    pub fn set_caps(&self, admin: Pubkey, user_cap: u64, pool_cap: u64) -> Instruction {
        self.ix(
            "set_config",
            &(0u8, user_cap, pool_cap),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn disable_market(&self, admin: Pubkey, index: u8) -> Instruction {
        self.ix(
            "set_config",
            &(3u8, index),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn set_fees(
        &self,
        admin: Pubkey,
        deposit: u64,
        withdraw: u64,
        order: u64,
        charge_rent: u8,
    ) -> Instruction {
        self.ix(
            "set_config",
            &(6u8, deposit, withdraw, order, charge_rent),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn set_rent_receiver(&self, admin: Pubkey, receiver: Pubkey) -> Instruction {
        self.ix(
            "set_config",
            &(7u8, receiver.to_bytes()),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn close_account(
        &self,
        closer: Pubkey,
        owner: Pubkey,
        destination: Pubkey,
        user_usdc: Pubkey,
    ) -> Instruction {
        self.ix(
            "close_account",
            &(),
            vec![
                AccountMeta::new_readonly(closer, true),
                AccountMeta::new(user_pda(&self.program_id, &owner), false),
                AccountMeta::new(self.pool, false),
                AccountMeta::new(destination, false),
                AccountMeta::new(user_usdc, false),
                AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
            ],
        )
    }

    pub fn lock_close_authority(&mut self, token_account: &Pubkey) {
        let mut account = self.context.svm.get_account(token_account).unwrap();
        account.data[129..133].copy_from_slice(&1u32.to_le_bytes());
        account.data[133..165].copy_from_slice(self.pool.as_ref());
        self.context.svm.set_account(*token_account, account).unwrap();
    }

    pub fn sol_mark_and_decimals(&self) -> (i64, i8) {
        let data = self
            .context
            .account_data(&parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap());
        let map =
            phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&data).unwrap();
        let metadata = map.find_by_symbol("SOL").unwrap().unwrap().metadata;
        let params = metadata.static_market_params();
        let ticks = metadata.oracle_price().mark_price.price.ticks.as_inner();
        (
            (ticks * params.tick_size.as_inner()) as i64,
            params.base_lot_decimals,
        )
    }

    pub fn set_admin(&self, admin: Pubkey, new_admin: Pubkey) -> Instruction {
        self.ix(
            "set_config",
            &5u8,
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
                AccountMeta::new_readonly(new_admin, true),
            ],
        )
    }

    pub fn token_account_at(&mut self, mint: &Pubkey, owner: &Pubkey) -> Pubkey {
        let key = Pubkey::new_unique();
        self.context
            .svm
            .set_account(key, token_account(mint, owner))
            .unwrap();
        key
    }

    pub fn garble_market_symbol(&mut self, symbol: &str) {
        let map = parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap();
        let mut account = self.context.svm.get_account(&map).unwrap();
        let entry = (0..)
            .map(|i| PERP_ASSET_MAP_FIRST_SYMBOL + i * PERP_ASSET_MAP_STRIDE)
            .take_while(|start| start + PERP_ASSET_MAP_STRIDE <= account.data.len())
            .find(|start| account.data[*start..*start + 16].starts_with(&[symbol.as_bytes(), &[0]].concat()))
            .expect("symbol in perp asset map");
        account.data[entry..entry + 16].fill(0xff);
        assert!(
            phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&account.data)
                .unwrap()
                .iter()
                .any(|entry| entry.is_err())
        );
        self.context.svm.set_account(map, account).unwrap();
    }

    pub fn set_paused(&self, admin: Pubkey, paused: u8) -> Instruction {
        self.ix(
            "set_config",
            &(1u8, paused),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn prime_market(&mut self) {
        self.context.send_fixture_transaction("oracleSetPrices");
        self.context.send_fixture_transaction("splineUpdatePrices");
        self.context.send_fixture_transaction("orderbookPlaceLevels");
    }

    #[allow(clippy::too_many_arguments)]
    pub fn order(
        &self,
        alias: Pubkey,
        market_index: u8,
        symbol: &str,
        buy: bool,
        base_lots: u64,
        reduce_only: bool,
    ) -> Vec<Instruction> {
        let market = self.context.market(symbol);
        let addresses = &self.context.fixture.addresses;
        let (gti, atb, tail) = self.tail();
        let limit: u64 = if buy { u32::MAX as u64 } else { 1 };
        let mut accounts = vec![
            AccountMeta::new_readonly(alias, true),
            AccountMeta::new(user_pda(&self.program_id, &alias), false),
            AccountMeta::new(self.pool, false),
            AccountMeta::new(self.pool_trader, false),
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new(parse_pubkey(&addresses.perp_asset_map).unwrap(), false),
            AccountMeta::new(parse_pubkey(&market.orderbook).unwrap(), false),
            AccountMeta::new(parse_pubkey(&market.spline).unwrap(), false),
        ];
        accounts.extend(tail);
        let ix = self.ix(
            "place_market_order",
            &(
                market_index,
                u8::from(!buy),
                base_lots,
                limit,
                u8::from(reduce_only),
                gti,
                atb,
            ),
            accounts,
        );
        vec![
            solana_compute_budget_interface::ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            ix,
        ]
    }

    pub fn pool_trader_base(&self) -> i64 {
        let data = self.context.account_data(&self.pool_trader);
        Trader::try_from_account_bytes(&data)
            .unwrap()
            .position_entries()
            .map(|entry| entry.position.base_lot_position.as_inner())
            .sum()
    }

    pub fn pool_trader_virtual_quote(&self) -> i64 {
        let data = self.context.account_data(&self.pool_trader);
        Trader::try_from_account_bytes(&data)
            .unwrap()
            .position_entries()
            .map(|entry| entry.position.virtual_quote_lot_position.as_inner())
            .sum()
    }

    pub fn liquidate(
        &self,
        liquidator: Pubkey,
        target: Pubkey,
        market_index: u8,
        symbol: &str,
    ) -> Vec<Instruction> {
        let market = self.context.market(symbol);
        let addresses = &self.context.fixture.addresses;
        let (gti, atb, tail) = self.tail();
        let mut accounts = vec![
            AccountMeta::new_readonly(liquidator, true),
            AccountMeta::new(user_pda(&self.program_id, &liquidator), false),
            AccountMeta::new(user_pda(&self.program_id, &target), false),
            AccountMeta::new(self.pool, false),
            AccountMeta::new(self.pool_trader, false),
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new(parse_pubkey(&addresses.perp_asset_map).unwrap(), false),
            AccountMeta::new(parse_pubkey(&market.orderbook).unwrap(), false),
            AccountMeta::new(parse_pubkey(&market.spline).unwrap(), false),
        ];
        accounts.extend(tail);
        let ix = self.ix("liquidate", &(market_index, gti, atb), accounts);
        vec![
            solana_compute_budget_interface::ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            ix,
        ]
    }

    pub fn rest_bid(&mut self, symbol: &str, price_usd: f64, base_lots: u64) {
        assert!(
            self.try_rest_bid("orderbookTrader", symbol, price_usd, base_lots),
            "rest-bid"
        );
    }

    pub fn try_rest_bid(&mut self, actor: &str, symbol: &str, price_usd: f64, base_lots: u64) -> bool {
        let market = self.context.market(symbol);
        let addresses = &self.context.fixture.addresses;
        let ticks = market.price_usd_to_ticks(price_usd, self.context.fixture_mint("fakeUsdc").decimals);
        let params = phoenix_rise::ix::limit_order::LimitOrderParams::builder()
            .trader(self.context.actor_pubkey(actor))
            .trader_account(self.context.actor_trader(actor))
            .perp_asset_map(parse_pubkey(&addresses.perp_asset_map).unwrap())
            .orderbook(parse_pubkey(&market.orderbook).unwrap())
            .spline_collection(parse_pubkey(&market.spline).unwrap())
            .global_trader_index(parse_pubkeys(&addresses.global_trader_index))
            .active_trader_buffer(parse_pubkeys(&addresses.active_trader_buffer))
            .side(phoenix_rise::ix::types::Side::Bid)
            .price_in_ticks(ticks)
            .num_base_lots(base_lots)
            .symbol(symbol)
            .subaccount_index(0)
            .build()
            .expect("limit params");
        let ix = phoenix_rise::ix::limit_order::create_place_limit_order_ix(params).expect("limit ix");
        self.context
            .try_send_instructions_with_metadata(vec![ix.into()], "payer")
            .is_ok()
    }

    pub fn mark(&self, symbol: &str) -> i64 {
        let market = self.context.market(symbol);
        let orderbook = parse_pubkey(&market.orderbook).unwrap();
        let data = self
            .context
            .account_data(&parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap());
        let map =
            phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&data).unwrap();
        for entry in map.iter() {
            let metadata = entry.unwrap().metadata;
            let params = metadata.static_market_params();
            if params.market_account == orderbook.to_bytes() {
                let ticks = metadata.oracle_price().mark_price.price.ticks.as_inner();
                return (ticks * params.tick_size.as_inner()) as i64;
            }
        }
        panic!("market {symbol} not in perp asset map")
    }

    pub fn pool_trader_equity(&self, mark: i64, cumulative: i64) -> i128 {
        let base = i128::from(self.pool_trader_base());
        let quote = i128::from(self.pool_trader_virtual_quote());
        i128::from(self.pool_trader_collateral())
            + base * i128::from(mark)
            + quote
            + self.pool_trader_unsettled_funding(cumulative)
    }

    pub fn user_equity(&self, alias: &Pubkey, mark: i64, cumulative: i64) -> i128 {
        let user = self.user_state(alias);
        let value: i128 = user
            .positions
            .iter()
            .filter(|position| position.base_lots != 0)
            .map(|position| {
                i128::from(position.base_lots) * i128::from(mark)
                    + i128::from(position.virtual_quote_lots)
                    + i128::from(pool::math::funding_payment(position, cumulative).unwrap())
            })
            .sum();
        i128::from(user.collateral) + value
    }

    pub fn fund_insurance(&self, funder: Pubkey, funder_usdc: Pubkey, amount: u64) -> Instruction {
        let (gti, atb, tail) = self.tail();
        let mut accounts = self.money_accounts(funder, Pubkey::default(), funder_usdc);
        accounts.remove(1);
        accounts.extend(tail);
        self.ix("fund_insurance", &(amount, gti, atb), accounts)
    }

    pub fn bump_funding(&mut self, symbol: &str, delta: i64) {
        let map_key = parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap();
        let orderbook = parse_pubkey(&self.context.market(symbol).orderbook).unwrap();
        let mut account = self.context.svm.get_account(&map_key).unwrap();
        let offset = {
            let map =
                phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&account.data)
                    .unwrap();
            map.iter()
                .map(|entry| entry.unwrap().metadata)
                .find(|metadata| metadata.static_market_params().market_account == orderbook.to_bytes())
                .map(|metadata| {
                    let layout = metadata.as_bytes();
                    let field = &metadata.funding_accumulator().cumulative_funding_rate as *const _ as usize;
                    let within = field - layout.as_ptr() as usize;
                    account
                        .data
                        .windows(layout.len())
                        .position(|window| window == layout)
                        .unwrap()
                        + within
                })
                .unwrap()
        };
        let old = i64::from_le_bytes(account.data[offset..offset + 8].try_into().unwrap());
        account.data[offset..offset + 8].copy_from_slice(&(old + delta).to_le_bytes());
        self.context.svm.set_account(map_key, account).unwrap();
    }

    pub fn cumulative_funding(&self, symbol: &str) -> i64 {
        let orderbook = parse_pubkey(&self.context.market(symbol).orderbook).unwrap();
        let data = self
            .context
            .account_data(&parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap());
        let map =
            phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&data).unwrap();
        map.iter()
            .map(|entry| entry.unwrap().metadata)
            .find(|metadata| metadata.static_market_params().market_account == orderbook.to_bytes())
            .unwrap()
            .funding_accumulator()
            .cumulative_funding_rate
            .as_inner()
    }

    pub fn pool_trader_unsettled_funding(&self, cumulative: i64) -> i128 {
        let data = self.context.account_data(&self.pool_trader);
        Trader::try_from_account_bytes(&data)
            .unwrap()
            .position_entries()
            .map(|entry| {
                let p = entry.position;
                -(i128::from(cumulative) - i128::from(p.cumulative_funding_snapshot.as_inner()))
                    * i128::from(p.base_lot_position.as_inner())
            })
            .sum()
    }

    pub fn set_fee(&self, admin: Pubkey, fee_bps: u16) -> Instruction {
        self.ix(
            "set_config",
            &(4u8, fee_bps),
            vec![
                AccountMeta::new_readonly(admin, true),
                AccountMeta::new(self.pool, false),
            ],
        )
    }

    pub fn claim_fees(&self, admin: Pubkey, destination: Pubkey, amount: u64) -> Instruction {
        let mut ix = self.withdraw(admin, Pubkey::default(), destination, amount);
        ix.data[..8].copy_from_slice(&compute_discriminant("global:claim_fees"));
        ix.accounts.remove(1);
        ix
    }

    pub fn reconcile(&self) -> Instruction {
        self.ix(
            "reconcile",
            &(),
            vec![
                AccountMeta::new(self.pool, false),
                AccountMeta::new_readonly(self.pool_trader, false),
            ],
        )
    }

    pub fn close_insurance(&self, caller: Pubkey, market_index: u8, symbol: &str) -> Vec<Instruction> {
        let mut ixs = self.order(caller, market_index, symbol, true, 1, false);
        let order = ixs.pop().unwrap();
        let (gti, atb, _) = self.tail();
        let mut accounts = order.accounts;
        accounts.remove(1);
        let ix = self.ix("close_insurance_position", &(market_index, gti, atb), accounts);
        ixs.push(ix);
        ixs
    }

    pub fn simulate_phoenix_close(&mut self, symbol: &str, delta_base: i64, quote: u64) {
        let asset_id = {
            let market = self.context.market(symbol);
            let data = self
                .context
                .account_data(&parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap());
            let map =
                phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&data).unwrap();
            let orderbook = parse_pubkey(&market.orderbook).unwrap().to_bytes();
            map.iter()
                .map(|entry| entry.unwrap().metadata)
                .find(|metadata| metadata.static_market_params().market_account == orderbook)
                .unwrap()
                .static_market_params()
                .asset_id() as u64
        };
        let mut account = self.context.svm.get_account(&self.pool_trader).unwrap();
        let trader = Trader::try_from_account_bytes(&account.data).unwrap();
        let entry = trader
            .position_entries()
            .find(|entry| entry.asset_id == asset_id)
            .unwrap();
        let old = entry.position;
        let mut raw = Vec::new();
        raw.extend(old.base_lot_position.as_inner().to_le_bytes());
        raw.extend(old.virtual_quote_lot_position.as_inner().to_le_bytes());
        raw.extend(old.cumulative_funding_snapshot.as_inner().to_le_bytes());
        let at = account
            .data
            .windows(raw.len())
            .position(|window| window == raw.as_slice())
            .unwrap();
        let mut position = pool::state::Position {
            base_lots: old.base_lot_position.as_inner(),
            virtual_quote_lots: old.virtual_quote_lot_position.as_inner(),
            funding_snapshot: old.cumulative_funding_snapshot.as_inner(),
            ..bytemuck::Zeroable::zeroed()
        };
        let cumulative = self.cumulative_funding(symbol);
        let funding = pool::math::funding_payment(&position, cumulative).unwrap();
        let realized = pool::math::apply_fill(&mut position, delta_base, quote).unwrap() + funding;
        account.data[at..at + 8].copy_from_slice(&position.base_lots.to_le_bytes());
        account.data[at + 8..at + 16].copy_from_slice(&position.virtual_quote_lots.to_le_bytes());
        account.data[at + 16..at + 24].copy_from_slice(&cumulative.to_le_bytes());
        let collateral = self.pool_trader_collateral();
        let collateral_at = account.data[..224]
            .windows(8)
            .position(|window| window == collateral.to_le_bytes())
            .unwrap();
        account.data[collateral_at..collateral_at + 8]
            .copy_from_slice(&(collateral + realized).to_le_bytes());
        self.context.svm.set_account(self.pool_trader, account).unwrap();
        assert_eq!(
            self.pool_trader_collateral(),
            collateral + realized,
            "collateral offset"
        );
    }

    pub fn insurance_equity(&self, market_index: usize, mark: i64, cumulative: i64) -> i128 {
        let insurance = self.pool_state().books[market_index].insurance;
        if insurance.base_lots == 0 {
            return i128::from(insurance.virtual_quote_lots);
        }
        i128::from(insurance.base_lots) * i128::from(mark)
            + i128::from(insurance.virtual_quote_lots)
            + i128::from(pool::math::funding_payment(&insurance, cumulative).unwrap())
    }

    pub fn insurance_total(&self, symbols: &[&str]) -> i128 {
        let gap_without_insurance = self.equity_gap_parts(&[], symbols, false);
        let gap_with_insurance = self.equity_gap_parts(&[], symbols, true);
        gap_without_insurance - gap_with_insurance
    }

    pub fn equity_gap(&self, users: &[Pubkey], symbols: &[&str]) -> i128 {
        self.equity_gap_parts(users, symbols, true)
    }

    fn equity_gap_parts(&self, users: &[Pubkey], symbols: &[&str], with_insurance: bool) -> i128 {
        let perp_asset_map = parse_pubkey(&self.context.fixture.addresses.perp_asset_map).unwrap();
        let map_data = self.context.account_data(&perp_asset_map);
        let map =
            phoenix_rise::accounts::perp_asset_map::PerpAssetMap::try_from_account_bytes(&map_data).unwrap();
        let mut by_asset = std::collections::HashMap::new();
        let mut by_index = Vec::new();
        for symbol in symbols {
            let orderbook = parse_pubkey(&self.context.market(symbol).orderbook)
                .unwrap()
                .to_bytes();
            let metadata = map
                .iter()
                .map(|entry| entry.unwrap().metadata)
                .find(|metadata| metadata.static_market_params().market_account == orderbook)
                .unwrap();
            let params = metadata.static_market_params();
            let mark = (metadata.oracle_price().mark_price.price.ticks.as_inner()
                * params.tick_size.as_inner()) as i64;
            let cumulative = metadata.funding_accumulator().cumulative_funding_rate.as_inner();
            by_asset.insert(params.asset_id() as u64, (mark, cumulative));
            by_index.push((mark, cumulative));
        }
        let value = |position: &pool::state::Position, (mark, cumulative): (i64, i64)| -> i128 {
            if position.base_lots == 0 {
                return i128::from(position.virtual_quote_lots);
            }
            i128::from(position.base_lots) * i128::from(mark)
                + i128::from(position.virtual_quote_lots)
                + i128::from(pool::math::funding_payment(position, cumulative).unwrap())
        };

        let trader_data = self.context.account_data(&self.pool_trader);
        let trader = Trader::try_from_account_bytes(&trader_data).unwrap();
        let mut held = i128::from(trader.state.quote_lot_collateral.as_inner());
        for entry in trader.position_entries() {
            let p = entry.position;
            let position = pool::state::Position {
                base_lots: p.base_lot_position.as_inner(),
                virtual_quote_lots: p.virtual_quote_lot_position.as_inner(),
                funding_snapshot: p.cumulative_funding_snapshot.as_inner(),
                ..bytemuck::Zeroable::zeroed()
            };
            held += value(&position, by_asset[&entry.asset_id]);
        }

        let pool = self.pool_state();
        let mut owed = i128::from(pool.protocol_fees);
        if with_insurance {
            owed += i128::from(pool.insurance);
            for (index, prices) in by_index.iter().enumerate() {
                owed += value(&pool.books[index].insurance, *prices);
            }
        }
        for alias in users {
            let user = self.user_state(alias);
            owed += i128::from(user.collateral);
            for position in user.positions.iter().filter(|position| position.base_lots != 0) {
                owed += value(position, by_index[usize::from(position.market_index)]);
            }
        }
        held - owed
    }
}
