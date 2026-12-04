use borsh::BorshDeserialize;
use phoenix_rise::ix;
use phoenix_rise::ix::constants::{EMBER_PROGRAM_ID, PHOENIX_PROGRAM_ID, SPL_TOKEN_PROGRAM_ID};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;
use pinocchio_token::instructions::Transfer;

use crate::state::{Account, POOL_SEED, Pool, UserAccount};
use crate::{PoolError, checks};

#[derive(BorshDeserialize)]
pub struct DepositArgs {
    pub amount: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

const FIXED_ACCOUNTS: usize = 17;
const MAX_CPI_ACCOUNTS: usize = 16;

pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = DepositArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    if accounts.len() < FIXED_ACCOUNTS {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (global_trader_index, active_trader_buffer) = checks::dynamic_tail(
        accounts,
        FIXED_ACCOUNTS,
        args.global_trader_index_count,
        args.active_trader_buffer_count,
    )?;
    let [
        alias,
        user,
        pool,
        alias_usdc,
        pool_usdc,
        pool_phoenix,
        usdc_mint,
        canonical_mint,
        ember_program,
        ember_state,
        ember_vault,
        token_program,
        phoenix_program,
        log_authority,
        global_config,
        pool_trader,
        global_vault,
    ] = &accounts[..FIXED_ACCOUNTS]
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };

    checks::signer(alias)?;
    checks::program(ember_program, &EMBER_PROGRAM_ID)?;
    checks::program(token_program, &SPL_TOKEN_PROGRAM_ID)?;
    checks::program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
    checks::owned_by_pool_program(pool)?;
    checks::owned_by_pool_program(user)?;
    if args.amount == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }

    let bump = {
        let data = pool.try_borrow_data()?;
        let state = Pool::load(&data)?;
        if state.paused != 0 {
            return Err(PoolError::Paused.into());
        }
        if pool_trader.key() != &state.phoenix_trader {
            return Err(PoolError::InvalidAccount.into());
        }
        state.bump
    };
    {
        let data = user.try_borrow_data()?;
        if &UserAccount::load(&data)?.owner != alias.key() {
            return Err(PoolError::Unauthorized.into());
        }
    }
    checks::token_account_of(pool_usdc, pool.key())?;
    checks::token_account_of(pool_phoenix, pool.key())?;

    let before = checks::trader_collateral(pool_trader, pool.key())?;
    let bump_seed = [bump];
    let pool_seeds = seeds!(POOL_SEED, &bump_seed);
    let signer = [Signer::from(&pool_seeds)];

    Transfer {
        from: alias_usdc,
        to: pool_usdc,
        authority: alias,
        amount: args.amount,
    }
    .invoke()?;

    let mut ember_scratch = ix::cpi::CpiScratch::<
        { ix::cpi::ember::EmberDeposit::ACCOUNT_COUNT },
        { ix::cpi::ember::EmberDeposit::DATA_LEN },
    >::new(ember_program);
    ix::cpi::ember::EmberDeposit {
        ember_program,
        trader: pool,
        ember_state,
        usdc_mint,
        canonical_mint,
        trader_usdc_account: pool_usdc,
        trader_phoenix_account: pool_phoenix,
        ember_vault,
        token_program,
    }
    .invoke_signed(
        ix::cpi::ember::EmberDepositArgs { amount: args.amount },
        &signer,
        &mut ember_scratch,
    )?;

    let mut phoenix_scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PhoenixDeposit::DATA_LEN },
    >::new(phoenix_program);
    ix::cpi::phoenix::PhoenixDeposit {
        phoenix_program,
        log_authority,
        global_config,
        trader: pool,
        trader_token_account: pool_phoenix,
        trader_account: pool_trader,
        global_vault,
        token_program,
        global_trader_index,
        active_trader_buffer,
        permission_account: None,
    }
    .invoke_signed(
        ix::cpi::phoenix::PhoenixDepositArgs { amount: args.amount },
        &signer,
        &mut phoenix_scratch,
    )?;

    let credited = checks::trader_collateral(pool_trader, pool.key())?
        .checked_sub(before)
        .filter(|delta| *delta > 0)
        .ok_or(PoolError::MathOverflow)?;

    let mut pool_data = pool.try_borrow_mut_data()?;
    let pool_state = Pool::load_mut(&mut pool_data)?;
    let mut user_data = user.try_borrow_mut_data()?;
    let user_state = UserAccount::load_mut(&mut user_data)?;
    user_state.collateral = user_state
        .collateral
        .checked_add(credited)
        .ok_or(PoolError::MathOverflow)?;
    pool_state.total_collateral = pool_state
        .total_collateral
        .checked_add(credited)
        .ok_or(PoolError::MathOverflow)?;
    if user_state.collateral as u64 > pool_state.user_cap
        || pool_state.total_collateral as u64 > pool_state.pool_cap
    {
        return Err(PoolError::CapExceeded.into());
    }
    Ok(())
}
