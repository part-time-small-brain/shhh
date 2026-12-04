use borsh::BorshDeserialize;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::sysvars::{Sysvar, rent::Rent};
use pinocchio::{ProgramResult, seeds};
use pinocchio_system::instructions::CreateAccount;

use crate::checks;
use crate::state::{Account, POOL_SEED, Pool};

#[derive(BorshDeserialize)]
pub struct InitPoolArgs {
    pub user_cap: u64,
    pub pool_cap: u64,
}

pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let [admin, pool, phoenix_trader, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let args = InitPoolArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    checks::signer(admin)?;
    checks::program(system_program, &solana_pubkey::Pubkey::default())?;

    let (pool_key, bump) = find_program_address(&[POOL_SEED], &crate::ID);
    if pool.key() != &pool_key {
        return Err(ProgramError::InvalidSeeds);
    }
    checks::trader_collateral(phoenix_trader, &pool_key)?;

    let space = size_of::<Pool>();
    let bump_seed = [bump];
    let signer_seeds = seeds!(POOL_SEED, &bump_seed);
    CreateAccount {
        from: admin,
        to: pool,
        lamports: Rent::get()?.minimum_balance(space),
        space: space as u64,
        owner: &crate::ID,
    }
    .invoke_signed(&[Signer::from(&signer_seeds)])?;

    let mut data = pool.try_borrow_mut_data()?;
    data[..8].copy_from_slice(&Pool::discriminator());
    let state = Pool::load_mut(&mut data)?;
    state.admin = *admin.key();
    state.phoenix_trader = *phoenix_trader.key();
    state.user_cap = args.user_cap;
    state.pool_cap = args.pool_cap;
    state.bump = bump;
    Ok(())
}
