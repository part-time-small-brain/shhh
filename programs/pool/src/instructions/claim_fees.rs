use borsh::BorshDeserialize;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::instructions::withdraw::{MoveOut, WithdrawArgs};
use crate::state::{Account, Pool};
use crate::{PoolError, checks, phoenix};

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = WithdrawArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    let [admin, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(admin)?;
    let out = MoveOut::load(rest, &args)?;
    let pool_state = phoenix::sync(out.pool, out.pool_trader)?;
    if &pool_state.admin != admin.key() {
        return Err(PoolError::Unauthorized.into());
    }
    if pool_state.insurance < 0 {
        return Err(PoolError::Paused.into());
    }
    let amount = i64::try_from(args.amount).map_err(|_| PoolError::MathOverflow)?;
    if amount > pool_state.protocol_fees {
        return Err(PoolError::InsufficientMargin.into());
    }
    out.pay(&pool_state, args.amount)?;
    let mut data = out.pool.try_borrow_mut_data()?;
    let pool = Pool::load_mut(&mut data)?;
    pool.protocol_fees -= amount;
    Ok(())
}
