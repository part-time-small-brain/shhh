use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::sysvars::{Sysvar, rent::Rent};
use pinocchio::{ProgramResult, seeds};
use pinocchio_system::instructions::CreateAccount;

use crate::checks;
use crate::state::{Account, USER_SEED, UserAccount};

pub fn process(accounts: &[AccountInfo], _args: &[u8]) -> ProgramResult {
    let [alias, payer, user, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(alias)?;
    checks::signer(payer)?;
    checks::program(system_program, &solana_pubkey::Pubkey::default())?;

    let (user_key, bump) = find_program_address(&[USER_SEED, alias.key()], &crate::ID);
    if user.key() != &user_key {
        return Err(ProgramError::InvalidSeeds);
    }

    let space = size_of::<UserAccount>();
    let bump_seed = [bump];
    let signer_seeds = seeds!(USER_SEED, alias.key(), &bump_seed);
    CreateAccount {
        from: payer,
        to: user,
        lamports: Rent::get()?.minimum_balance(space),
        space: space as u64,
        owner: &crate::ID,
    }
    .invoke_signed(&[Signer::from(&signer_seeds)])?;

    let mut data = user.try_borrow_mut_data()?;
    data[..8].copy_from_slice(&UserAccount::discriminator());
    let state = UserAccount::load_mut(&mut data)?;
    state.owner = *alias.key();
    state.bump = bump;
    Ok(())
}
