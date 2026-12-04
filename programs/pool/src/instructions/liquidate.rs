use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

pub fn process(_accounts: &[AccountInfo], _args: &[u8]) -> ProgramResult {
    Err(ProgramError::InvalidInstructionData)
}
