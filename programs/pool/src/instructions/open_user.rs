use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::sysvars::{Sysvar, clock::Clock};
use pinocchio::{ProgramResult, seeds};

use crate::checks;
use crate::state::{Account, RENT_FROM_OWNER, RENT_FROM_SPONSOR, USER_SEED, UserAccount};

#[inline(never)]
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

    let bump_seed = [bump];
    let signer_seeds = seeds!(USER_SEED, alias.key(), &bump_seed);
    checks::create_pda(
        payer,
        user,
        size_of::<UserAccount>(),
        &[Signer::from(&signer_seeds)],
    )?;

    let mut data = user.try_borrow_mut_data()?;
    data[..8].copy_from_slice(&UserAccount::discriminator());
    let state = UserAccount::load_mut(&mut data)?;
    state.owner = *alias.key();
    state.bump = bump;
    state.setup_pending = 1;
    state.rent_paid = if payer.key() == alias.key() {
        RENT_FROM_OWNER
    } else {
        RENT_FROM_SPONSOR
    };
    state.created_slot = Clock::get()?.slot;
    state.version = crate::state::VERSION;
    Ok(())
}
