use borsh::BorshDeserialize;
use phoenix_rise::ix;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;
use pinocchio_token::instructions::Transfer;

use crate::state::{Account, POOL_SEED, Pool, UserAccount};
use crate::{PoolError, checks, phoenix};

#[derive(BorshDeserialize)]
pub struct DepositArgs {
    pub amount: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub const MOVE_IN_ACCOUNTS: usize = 15;
const MAX_CPI_ACCOUNTS: usize = 16;

#[inline(never)]
pub fn move_in(
    funder: &AccountInfo,
    accounts: &[AccountInfo],
    args: &DepositArgs,
    allow_paused: bool,
) -> Result<Box<Pool>, ProgramError> {
    let (global_trader_index, active_trader_buffer) = checks::dynamic_tail(
        accounts,
        MOVE_IN_ACCOUNTS,
        args.global_trader_index_count,
        args.active_trader_buffer_count,
    )?;
    let [
        pool,
        funder_usdc,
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
    ] = &accounts[..MOVE_IN_ACCOUNTS]
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(funder)?;
    if checks::money_route(accounts)?.deposit_cooldown_slots != 0 {
        return Err(PoolError::PhoenixDepositCooldown.into());
    }
    if args.amount == 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let pool_state = phoenix::sync(pool, pool_trader)?;
    if pool_state.paused != 0 && !allow_paused {
        return Err(PoolError::Paused.into());
    }

    let bump_seed = [pool_state.bump];
    let pool_seeds = seeds!(POOL_SEED, &bump_seed);
    let signer = [Signer::from(&pool_seeds)];
    let canonical_before = checks::token_balance(pool_phoenix)?;

    Transfer {
        from: funder_usdc,
        to: pool_usdc,
        authority: funder,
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
    if checks::token_balance(pool_phoenix)? != canonical_before + args.amount {
        return Err(PoolError::InvalidAccount.into());
    }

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
    if checks::token_balance(pool_phoenix)? != canonical_before {
        return Err(PoolError::InvalidAccount.into());
    }
    let amount = i64::try_from(args.amount).map_err(|_| PoolError::MathOverflow)?;
    phoenix::finish(pool, pool_trader, phoenix::Expected::money(amount), None)?;
    Ok(pool_state)
}

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = DepositArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    let [alias, user, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::owned_by_pool_program(user)?;
    let has_position = {
        let data = user.try_borrow_data()?;
        let state = UserAccount::load(&data)?;
        if &state.owner != alias.key() {
            return Err(PoolError::Unauthorized.into());
        }
        state.positions.iter().any(|position| position.base_lots != 0)
    };
    move_in(alias, rest, &args, has_position)?;
    let pool = &rest[0];

    let mut pool_data = pool.try_borrow_mut_data()?;
    let pool_mut = Pool::load_mut(&mut pool_data)?;
    let mut user_data = user.try_borrow_mut_data()?;
    let user_state = UserAccount::load_mut(&mut user_data)?;
    let setup = if user_state.setup_pending != 0 {
        pool_mut.setup_fee
    } else {
        0
    };
    let fee = pool_mut
        .deposit_fee
        .checked_add(setup)
        .ok_or(PoolError::MathOverflow)?;
    if args.amount <= fee {
        return Err(PoolError::AmountBelowFee.into());
    }
    let credited = i64::try_from(args.amount - fee).map_err(|_| PoolError::MathOverflow)?;
    let fee = i64::try_from(fee).map_err(|_| PoolError::MathOverflow)?;
    user_state.setup_pending = 0;
    user_state.collateral = user_state
        .collateral
        .checked_add(credited)
        .ok_or(PoolError::MathOverflow)?;
    pool_mut.total_collateral = pool_mut
        .total_collateral
        .checked_add(credited)
        .ok_or(PoolError::MathOverflow)?;
    pool_mut.protocol_fees = pool_mut
        .protocol_fees
        .checked_add(fee)
        .ok_or(PoolError::MathOverflow)?;
    if i128::from(user_state.collateral) > i128::from(pool_mut.user_cap)
        || i128::from(pool_mut.total_collateral) > i128::from(pool_mut.pool_cap)
    {
        return Err(PoolError::CapExceeded.into());
    }
    Ok(())
}
