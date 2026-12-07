use bytemuck::{Pod, Zeroable};
use phoenix_rise::ix::constants::compute_discriminant;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::PoolError;

pub const POOL_SEED: &[u8] = b"pool";
pub const USER_SEED: &[u8] = b"user";
pub const MAX_MARKETS: usize = 8;
pub const MAX_POSITIONS: usize = 8;
pub const VERSION: u8 = 1;
pub const ABANDONED_AFTER_SLOTS: u64 = 1_512_000;
pub const RENT_FROM_SPONSOR: u8 = 0;
pub const RENT_FROM_OWNER: u8 = 1;
pub const RENT_FROM_OWNER_WITH_USDC_ACCOUNT: u8 = 2;

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct MarketConfig {
    pub symbol: [u8; 8],
    pub phoenix_market: Pubkey,
    pub asset_id: u32,
    pub _pad0: [u8; 4],
    pub tick_size: u64,
    pub im_bps: u16,
    pub mm_bps: u16,
    pub liq_fee_bps: u16,
    pub enabled: u8,
    pub _pad1: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Position {
    pub market_index: u8,
    pub _pad: [u8; 7],
    pub base_lots: i64,
    pub virtual_quote_lots: i64,
    pub funding_snapshot: i64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct MarketBook {
    pub phoenix_base_lots: i64,
    pub phoenix_virtual_quote_lots: i64,
    pub phoenix_funding_snapshot: i64,
    pub insurance: Position,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Pool {
    pub discriminator: [u8; 8],
    pub version: u8,
    pub paused: u8,
    pub bump: u8,
    pub _pad0: [u8; 5],
    pub admin: Pubkey,
    pub phoenix_trader: Pubkey,
    pub insurance: i64,
    pub total_collateral: i64,
    pub protocol_fees: i64,
    pub phoenix_collateral: i64,
    pub user_cap: u64,
    pub pool_cap: u64,
    pub fee_bps: u16,
    pub _pad1: [u8; 6],
    pub markets: [MarketConfig; MAX_MARKETS],
    pub books: [MarketBook; MAX_MARKETS],
    pub deposit_fee: u64,
    pub withdraw_fee: u64,
    pub order_fee: u64,
    pub charge_rent: u8,
    pub _pad2: [u8; 7],
    pub rent_receiver: Pubkey,
    pub _reserved: [u64; 24],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct UserAccount {
    pub discriminator: [u8; 8],
    pub version: u8,
    pub bump: u8,
    pub setup_pending: u8,
    pub rent_paid: u8,
    pub _pad: [u8; 4],
    pub owner: Pubkey,
    pub collateral: i64,
    pub positions: [Position; MAX_POSITIONS],
    pub created_slot: u64,
    pub _reserved: [u64; 7],
}

const _: () = assert!(size_of::<MarketConfig>() == 64);
const _: () = assert!(size_of::<MarketBook>() == 56);
const _: () = assert!(size_of::<Pool>() == 1352);
const _: () = assert!(size_of::<Position>() == 32);
const _: () = assert!(size_of::<UserAccount>() == 376);

pub trait Account: Pod {
    const TAG: &'static str;

    fn discriminator() -> [u8; 8] {
        compute_discriminant(Self::TAG)
    }

    fn load(data: &[u8]) -> Result<&Self, ProgramError> {
        let account: &Self = bytemuck::try_from_bytes(data).map_err(|_| PoolError::InvalidAccount)?;
        if bytemuck::bytes_of(account)[..8] != Self::discriminator() {
            return Err(PoolError::InvalidAccount.into());
        }
        Ok(account)
    }

    fn load_mut(data: &mut [u8]) -> Result<&mut Self, ProgramError> {
        if data.len() < 8 || data[..8] != Self::discriminator() {
            return Err(PoolError::InvalidAccount.into());
        }
        bytemuck::try_from_bytes_mut(data).map_err(|_| PoolError::InvalidAccount.into())
    }
}

impl Account for Pool {
    const TAG: &'static str = "account:Pool";
}

impl Account for UserAccount {
    const TAG: &'static str = "account:UserAccount";
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::mem::offset_of;

    fn vectors() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../testdata/vectors.json")).unwrap()
    }

    fn assert_layout(name: &str, size: usize, offsets: &[(&str, usize)]) {
        let v = vectors();
        let account = &v["accounts"][name];
        assert_eq!(account["size"].as_u64().unwrap() as usize, size, "{name} size");
        let fields = account["fields"].as_array().unwrap();
        assert_eq!(fields.len(), offsets.len(), "{name} field count");
        for (field, (field_name, offset)) in fields.iter().zip(offsets) {
            assert_eq!(field[0].as_str().unwrap(), *field_name, "{name} field order");
            assert_eq!(
                field[2].as_u64().unwrap() as usize,
                *offset,
                "{name}.{field_name} offset"
            );
        }
    }

    #[test]
    fn layouts_match_vectors() {
        assert_layout(
            "Pool",
            size_of::<Pool>(),
            &[
                ("discriminator", offset_of!(Pool, discriminator)),
                ("version", offset_of!(Pool, version)),
                ("paused", offset_of!(Pool, paused)),
                ("bump", offset_of!(Pool, bump)),
                ("admin", offset_of!(Pool, admin)),
                ("phoenix_trader", offset_of!(Pool, phoenix_trader)),
                ("insurance", offset_of!(Pool, insurance)),
                ("total_collateral", offset_of!(Pool, total_collateral)),
                ("protocol_fees", offset_of!(Pool, protocol_fees)),
                ("phoenix_collateral", offset_of!(Pool, phoenix_collateral)),
                ("user_cap", offset_of!(Pool, user_cap)),
                ("pool_cap", offset_of!(Pool, pool_cap)),
                ("fee_bps", offset_of!(Pool, fee_bps)),
                ("markets", offset_of!(Pool, markets)),
                ("books", offset_of!(Pool, books)),
                ("deposit_fee", offset_of!(Pool, deposit_fee)),
                ("withdraw_fee", offset_of!(Pool, withdraw_fee)),
                ("order_fee", offset_of!(Pool, order_fee)),
                ("charge_rent", offset_of!(Pool, charge_rent)),
                ("rent_receiver", offset_of!(Pool, rent_receiver)),
            ],
        );
        assert_layout(
            "MarketConfig",
            size_of::<MarketConfig>(),
            &[
                ("symbol", offset_of!(MarketConfig, symbol)),
                ("phoenix_market", offset_of!(MarketConfig, phoenix_market)),
                ("asset_id", offset_of!(MarketConfig, asset_id)),
                ("tick_size", offset_of!(MarketConfig, tick_size)),
                ("im_bps", offset_of!(MarketConfig, im_bps)),
                ("mm_bps", offset_of!(MarketConfig, mm_bps)),
                ("liq_fee_bps", offset_of!(MarketConfig, liq_fee_bps)),
                ("enabled", offset_of!(MarketConfig, enabled)),
            ],
        );
        assert_layout(
            "MarketBook",
            size_of::<MarketBook>(),
            &[
                ("phoenix_base_lots", offset_of!(MarketBook, phoenix_base_lots)),
                (
                    "phoenix_virtual_quote_lots",
                    offset_of!(MarketBook, phoenix_virtual_quote_lots),
                ),
                (
                    "phoenix_funding_snapshot",
                    offset_of!(MarketBook, phoenix_funding_snapshot),
                ),
                ("insurance", offset_of!(MarketBook, insurance)),
            ],
        );
        assert_layout(
            "UserAccount",
            size_of::<UserAccount>(),
            &[
                ("discriminator", offset_of!(UserAccount, discriminator)),
                ("version", offset_of!(UserAccount, version)),
                ("bump", offset_of!(UserAccount, bump)),
                ("setup_pending", offset_of!(UserAccount, setup_pending)),
                ("rent_paid", offset_of!(UserAccount, rent_paid)),
                ("owner", offset_of!(UserAccount, owner)),
                ("collateral", offset_of!(UserAccount, collateral)),
                ("positions", offset_of!(UserAccount, positions)),
                ("created_slot", offset_of!(UserAccount, created_slot)),
            ],
        );
        assert_layout(
            "Position",
            size_of::<Position>(),
            &[
                ("market_index", offset_of!(Position, market_index)),
                ("base_lots", offset_of!(Position, base_lots)),
                ("virtual_quote_lots", offset_of!(Position, virtual_quote_lots)),
                ("funding_snapshot", offset_of!(Position, funding_snapshot)),
            ],
        );
    }

    #[test]
    fn abandonment_delay_matches_vectors() {
        assert_eq!(
            vectors()["abandonedAfterSlots"].as_u64().unwrap(),
            ABANDONED_AFTER_SLOTS
        );
    }

    #[test]
    fn account_discriminators_match_vectors() {
        let v = vectors();
        let hex = |d: [u8; 8]| d.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(v["accounts"]["Pool"]["discriminator"], hex(Pool::discriminator()));
        assert_eq!(
            v["accounts"]["UserAccount"]["discriminator"],
            hex(UserAccount::discriminator())
        );
    }

    #[test]
    fn load_rejects_wrong_discriminator_and_size() {
        let mut data = vec![0u64; size_of::<UserAccount>() / 8];
        let bytes: &mut [u8] = bytemuck::cast_slice_mut(&mut data);
        assert!(UserAccount::load(bytes).is_err());
        bytes[..8].copy_from_slice(&Pool::discriminator());
        assert!(UserAccount::load(bytes).is_err());
        bytes[..8].copy_from_slice(&UserAccount::discriminator());
        assert!(UserAccount::load(bytes).is_ok());
        assert!(UserAccount::load(&bytes[..size_of::<UserAccount>() - 8]).is_err());
        assert!(Pool::load(bytes).is_err());
    }
}
