use phoenix_rise::accounts::global_config::GlobalConfig;
use phoenix_rise::ix::constants::{
    EMBER_PROGRAM_ID, PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_PROGRAM_ID, SPL_TOKEN_PROGRAM_ID,
};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::{Sysvar, rent::Rent};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};
use pinocchio_token::state::TokenAccount;
use solana_pubkey::Pubkey as SolanaPubkey;

use crate::PoolError;

pub const EMBER_STATE: Pubkey = pinocchio_pubkey::pubkey!("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
pub const EMBER_VAULT: Pubkey = pinocchio_pubkey::pubkey!("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");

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

pub fn token_account_of(account: &AccountInfo, owner: &Pubkey, mint: &Pubkey) -> Result<(), ProgramError> {
    let token = TokenAccount::from_account_info(account)?;
    if token.owner() != owner || token.mint() != mint {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(())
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
    pub canonical_mint: Pubkey,
    pub global_vault: Pubkey,
    pub deposit_cooldown_slots: u64,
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
        canonical_mint: config.canonical_token_mint_key(),
        global_vault: config.global_vault_key(),
        deposit_cooldown_slots: config.deposit_cooldown_period_in_slots(),
    })
}

pub fn money_route(accounts: &[AccountInfo]) -> Result<PhoenixKeys, ProgramError> {
    let [
        pool,
        _,
        pool_usdc,
        pool_phoenix,
        usdc_mint,
        canonical_mint,
        ember_program,
        ember_state,
        ember_vault,
        token_program,
        phoenix_program,
        _,
        global_config,
        _,
        global_vault,
        ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    owned_by_pool_program(pool)?;
    program(ember_program, &EMBER_PROGRAM_ID)?;
    program(token_program, &SPL_TOKEN_PROGRAM_ID)?;
    program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
    let keys = phoenix_keys(global_config)?;
    if ember_state.key() != &EMBER_STATE
        || ember_vault.key() != &EMBER_VAULT
        || canonical_mint.key() != &keys.canonical_mint
        || global_vault.key() != &keys.global_vault
    {
        return Err(PoolError::InvalidAccount.into());
    }
    token_account_of(pool_usdc, pool.key(), usdc_mint.key())?;
    token_account_of(pool_phoenix, pool.key(), canonical_mint.key())?;
    Ok(keys)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ember_accounts_are_embers_pdas_for_phoenix() {
        for (seed, expected) in [
            (b"state".as_slice(), EMBER_STATE),
            (b"vault".as_slice(), EMBER_VAULT),
        ] {
            let (key, _) =
                SolanaPubkey::find_program_address(&[PHOENIX_PROGRAM_ID.as_ref(), seed], &EMBER_PROGRAM_ID);
            assert_eq!(key.to_bytes(), expected);
        }
    }
}
