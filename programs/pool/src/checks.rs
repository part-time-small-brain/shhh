use phoenix_rise::accounts::trader::TraderHeader;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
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
    if !trader.is_owned_by(&phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID.to_bytes()) {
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
