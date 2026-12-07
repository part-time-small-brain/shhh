use phoenix_rise::ix::constants::SPL_TOKEN_PROGRAM_ID;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;
use pinocchio::sysvars::{Sysvar, clock::Clock};
use pinocchio_token::instructions::CloseAccount;
use pinocchio_token::state::TokenAccount;

use crate::state::{
    ABANDONED_AFTER_SLOTS, Account, POOL_SEED, Pool, RENT_FROM_OWNER_WITH_USDC_ACCOUNT, RENT_FROM_SPONSOR,
    UserAccount,
};
use crate::{PoolError, checks};

#[inline(never)]
pub fn process(accounts: &[AccountInfo], _args: &[u8]) -> ProgramResult {
    let [closer, user, pool, destination, user_usdc, token_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(closer)?;
    checks::owned_by_pool_program(user)?;
    checks::owned_by_pool_program(pool)?;
    checks::program(token_program, &SPL_TOKEN_PROGRAM_ID)?;

    let state = *UserAccount::load(&user.try_borrow_data()?)?;
    let pool_state = *Pool::load(&pool.try_borrow_data()?)?;
    let withdraw_fee = i64::try_from(pool_state.withdraw_fee).map_err(|_| PoolError::MathOverflow)?;
    let dust = state.collateral;
    if !(0..=withdraw_fee).contains(&dust) || state.positions.iter().any(|position| position.base_lots != 0) {
        return Err(PoolError::AccountNotEmpty.into());
    }
    let sponsor_paid = state.rent_paid == RENT_FROM_SPONSOR;
    if closer.key() != &state.owner {
        let abandoned = dust == 0
            && sponsor_paid
            && state.setup_pending != 0
            && state.created_slot != 0
            && Clock::get()?.slot >= state.created_slot.saturating_add(ABANDONED_AFTER_SLOTS);
        if !abandoned {
            return Err(PoolError::Unauthorized.into());
        }
    }
    let refund_to = if sponsor_paid {
        pool_state.rent_receiver
    } else {
        state.owner
    };
    if refund_to == [0; 32] || destination.key() != &refund_to {
        return Err(PoolError::InvalidAccount.into());
    }

    let usdc_rent_follows = sponsor_paid || state.rent_paid == RENT_FROM_OWNER_WITH_USDC_ACCOUNT;
    if usdc_rent_follows && closable(user_usdc, &state.owner, pool.key())? {
        let bump_seed = [pool_state.bump];
        let pool_seeds = seeds!(POOL_SEED, &bump_seed);
        CloseAccount {
            account: user_usdc,
            destination,
            authority: pool,
        }
        .invoke_signed(&[Signer::from(&pool_seeds)])?;
    }

    if dust > 0 {
        let mut pool_data = pool.try_borrow_mut_data()?;
        let pool_mut = Pool::load_mut(&mut pool_data)?;
        pool_mut.total_collateral = pool_mut
            .total_collateral
            .checked_sub(dust)
            .ok_or(PoolError::MathOverflow)?;
        pool_mut.insurance = pool_mut
            .insurance
            .checked_add(dust)
            .ok_or(PoolError::MathOverflow)?;
    }

    let refund = destination
        .lamports()
        .checked_add(user.lamports())
        .ok_or(PoolError::MathOverflow)?;
    *destination.try_borrow_mut_lamports()? = refund;
    *user.try_borrow_mut_lamports()? = 0;
    user.close()
}

fn closable(account: &AccountInfo, owner: &[u8; 32], pool: &[u8; 32]) -> Result<bool, ProgramError> {
    if !account.is_owned_by(&SPL_TOKEN_PROGRAM_ID.to_bytes()) || account.data_len() != TokenAccount::LEN {
        return Ok(false);
    }
    let token = TokenAccount::from_account_info(account)?;
    if token.owner() != owner {
        return Err(PoolError::InvalidAccount.into());
    }
    Ok(token.close_authority() == Some(pool) && token.amount() == 0)
}
