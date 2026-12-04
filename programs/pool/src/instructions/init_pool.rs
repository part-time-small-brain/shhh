use borsh::BorshDeserialize;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::seeds;

use crate::state::{Account, POOL_SEED, Pool};
use crate::{PoolError, checks};

#[cfg(target_os = "solana")]
pub const ADMIN: Option<[u8; 32]> = Some(five8_const::decode_32_const(env!("POOL_ADMIN")));
#[cfg(not(target_os = "solana"))]
pub const ADMIN: Option<[u8; 32]> = None;

#[derive(BorshDeserialize)]
pub struct InitPoolArgs {
    pub user_cap: u64,
    pub pool_cap: u64,
}

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let [admin, pool, phoenix_trader, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let args = InitPoolArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    checks::signer(admin)?;
    checks::program(system_program, &solana_pubkey::Pubkey::default())?;
    if ADMIN.is_some_and(|expected| admin.key() != &expected) {
        return Err(PoolError::Unauthorized.into());
    }

    let (pool_key, bump) = find_program_address(&[POOL_SEED], &crate::ID);
    if pool.key() != &pool_key {
        return Err(ProgramError::InvalidSeeds);
    }
    let (trader_key, _) =
        find_program_address(&[b"trader", &pool_key, &[0, 0]], &PHOENIX_PROGRAM_ID.to_bytes());
    if phoenix_trader.key() != &trader_key {
        return Err(PoolError::InvalidAccount.into());
    }

    let bump_seed = [bump];
    let signer_seeds = seeds!(POOL_SEED, &bump_seed);
    checks::create_pda(admin, pool, size_of::<Pool>(), &[Signer::from(&signer_seeds)])?;

    let mut data = pool.try_borrow_mut_data()?;
    data[..8].copy_from_slice(&Pool::discriminator());
    let state = Pool::load_mut(&mut data)?;
    state.admin = *admin.key();
    state.phoenix_trader = *phoenix_trader.key();
    state.user_cap = args.user_cap;
    state.pool_cap = args.pool_cap;
    state.bump = bump;
    state.version = crate::state::VERSION;
    drop(data);
    crate::phoenix::finish(pool, phoenix_trader)
}
