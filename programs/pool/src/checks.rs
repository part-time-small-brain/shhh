use phoenix_rise::accounts::global_config::GlobalConfig;
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::constants::{PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_PROGRAM_ID};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::{Sysvar, rent::Rent};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};
use pinocchio_token::state::TokenAccount;
use solana_pubkey::Pubkey as SolanaPubkey;

use crate::PoolError;

pub fn signer(account: &AccountInfo) -> Result<(), ProgramError> {
    if !account.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    Ok(())
}

pub fn program(account: &AccountInfo, expected: &SolanaPubkey) -> Result<(), ProgramError> {
    if account.key() != &expected.to_bytes() {
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}

pub fn owned_by_pool_program(account: &AccountInfo) -> Result<(), ProgramError> {
    if !account.is_owned_by(&crate::ID) {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(())
}

pub fn token_account_of(account: &AccountInfo, owner: &Pubkey) -> Result<(), ProgramError> {
    let token = TokenAccount::from_account_info(account)?;
    if token.owner() != owner {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(())
}

pub fn trader_collateral(trader: &AccountInfo, authority: &Pubkey) -> Result<i64, ProgramError> {
    if !trader.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes()) {
        return Err(PoolError::InvalidAccount.into());
    }
    let data = trader.try_borrow_data()?;
    let header = TraderHeader::try_read_from_account_bytes(&data).map_err(|_| PoolError::InvalidAccount)?;
    if &header.authority != authority {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(header.trader_state.quote_lot_collateral.as_inner())
}

pub fn dynamic_tail(
    accounts: &[AccountInfo],
    fixed: usize,
    global_trader_index_count: u8,
    active_trader_buffer_count: u8,
) -> Result<(&[AccountInfo], &[AccountInfo]), ProgramError> {
    let gti_end = fixed + global_trader_index_count as usize;
    let end = gti_end + active_trader_buffer_count as usize;
    if accounts.len() != end {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    Ok((&accounts[fixed..gti_end], &accounts[gti_end..end]))
}

pub struct PhoenixKeys {
    pub perp_asset_map: Pubkey,
    pub withdraw_queue: Pubkey,
}

pub fn pinned_perp_asset_map(
    global_config: &AccountInfo,
    perp_asset_map: &AccountInfo,
) -> Result<(), ProgramError> {
    if perp_asset_map.key() != &phoenix_keys(global_config)?.perp_asset_map {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(())
}

pub fn phoenix_keys(global_config: &AccountInfo) -> Result<PhoenixKeys, ProgramError> {
    if global_config.key() != &PHOENIX_GLOBAL_CONFIGURATION.to_bytes()
        || !global_config.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes())
    {
        return Err(PoolError::InvalidAccount.into());
    }
    let data = global_config.try_borrow_data()?;
    let config = GlobalConfig::try_from_account_bytes(&data).map_err(|_| PoolError::InvalidAccount)?;
    Ok(PhoenixKeys {
        perp_asset_map: config.perp_asset_map_key(),
        withdraw_queue: config.withdraw_queue_key(),
    })
}

pub fn token_balance(account: &AccountInfo) -> Result<u64, ProgramError> {
    Ok(TokenAccount::from_account_info(account)?.amount())
}

pub fn create_pda(
    payer: &AccountInfo,
    account: &AccountInfo,
    space: usize,
    signer: &[Signer],
) -> Result<(), ProgramError> {
    if account.is_owned_by(&crate::ID) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let rent = Rent::get()?.minimum_balance(space);
    if account.lamports() < rent {
        Transfer {
            from: payer,
            to: account,
            lamports: rent - account.lamports(),
        }
        .invoke()?;
    }
    Allocate {
        account,
        space: space as u64,
    }
    .invoke_signed(signer)?;
    Assign {
        account,
        owner: &crate::ID,
    }
    .invoke_signed(signer)
}
