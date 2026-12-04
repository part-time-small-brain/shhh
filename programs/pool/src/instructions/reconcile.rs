use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::{checks, phoenix};

#[inline(never)]
pub fn process(accounts: &[AccountInfo], _args: &[u8]) -> ProgramResult {
    let [pool, pool_trader] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::owned_by_pool_program(pool)?;
    phoenix::sync(pool, pool_trader)?;
    Ok(())
}
