use borsh::BorshDeserialize;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::PoolError;
use crate::instructions::deposit::{DepositArgs, move_in};
use crate::state::{Account, Pool};

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = DepositArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    let [funder, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    move_in(funder, rest, &args, true)?;
    let mut data = rest[0].try_borrow_mut_data()?;
    let pool = Pool::load_mut(&mut data)?;
    let amount = i64::try_from(args.amount).map_err(|_| PoolError::MathOverflow)?;
    pool.insurance = pool
        .insurance
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    Ok(())
}
