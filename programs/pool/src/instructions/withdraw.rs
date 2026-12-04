use borsh::BorshDeserialize;
use phoenix_rise::ix;
use phoenix_rise::ix::constants::{EMBER_PROGRAM_ID, PHOENIX_PROGRAM_ID, SPL_TOKEN_PROGRAM_ID};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;
use pinocchio::sysvars::{Sysvar, clock::Clock};
use pinocchio_token::instructions::Transfer;

use crate::market;
use crate::state::{Account, POOL_SEED, Pool, UserAccount};
use crate::{PoolError, checks, phoenix};

#[derive(BorshDeserialize)]
pub struct WithdrawArgs {
    pub amount: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub const MOVE_OUT_ACCOUNTS: usize = 17;
const MAX_CPI_ACCOUNTS: usize = 16;

pub struct MoveOut<'a> {
    pub pool: &'a AccountInfo,
    pub pool_trader: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    accounts: &'a [AccountInfo],
    global_trader_index: &'a [AccountInfo],
    active_trader_buffer: &'a [AccountInfo],
}

impl<'a> MoveOut<'a> {
    pub fn load(accounts: &'a [AccountInfo], args: &WithdrawArgs) -> Result<Self, ProgramError> {
        let (global_trader_index, active_trader_buffer) = checks::dynamic_tail(
            accounts,
            MOVE_OUT_ACCOUNTS,
            args.global_trader_index_count,
            args.active_trader_buffer_count,
        )?;
        let keys = checks::phoenix_keys(&accounts[12])?;
        let (perp_asset_map, withdraw_queue) = (&accounts[15], &accounts[16]);
        if perp_asset_map.key() != &keys.perp_asset_map
            || withdraw_queue.key() != &keys.withdraw_queue
            || !withdraw_queue.is_owned_by(&PHOENIX_PROGRAM_ID.to_bytes())
        {
            return Err(PoolError::InvalidAccount.into());
        }
        checks::owned_by_pool_program(&accounts[0])?;
        Ok(Self {
            pool: &accounts[0],
            pool_trader: &accounts[13],
            perp_asset_map,
            accounts,
            global_trader_index,
            active_trader_buffer,
        })
    }

    #[inline(never)]
    pub fn pay(&self, pool_state: &Pool, amount: u64) -> Result<(), ProgramError> {
        let [
            pool,
            destination_usdc,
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
            perp_asset_map,
            withdraw_queue,
        ] = &self.accounts[..MOVE_OUT_ACCOUNTS]
        else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        let (global_trader_index, active_trader_buffer) =
            (self.global_trader_index, self.active_trader_buffer);
        checks::program(ember_program, &EMBER_PROGRAM_ID)?;
        checks::program(token_program, &SPL_TOKEN_PROGRAM_ID)?;
        checks::program(phoenix_program, &PHOENIX_PROGRAM_ID)?;
        checks::token_account_of(pool_usdc, pool.key())?;
        checks::token_account_of(pool_phoenix, pool.key())?;
        if amount == 0 {
            return Err(ProgramError::InvalidInstructionData);
        }

        let bump_seed = [pool_state.bump];
        let pool_seeds = seeds!(POOL_SEED, &bump_seed);
        let signer = [Signer::from(&pool_seeds)];
        let canonical_before = checks::token_balance(pool_phoenix)?;
        let mut phoenix_scratch = ix::cpi::CpiScratch::<
            { MAX_CPI_ACCOUNTS },
            { ix::cpi::phoenix::PhoenixWithdraw::DATA_LEN },
        >::new(phoenix_program);
        ix::cpi::phoenix::PhoenixWithdraw {
            phoenix_program,
            log_authority,
            global_config,
            trader: pool,
            trader_account: pool_trader,
            perp_asset_map,
            global_vault,
            trader_token_account: pool_phoenix,
            token_program,
            global_trader_index,
            active_trader_buffer,
            withdraw_queue,
        }
        .invoke_signed(
            ix::cpi::phoenix::PhoenixWithdrawArgs { amount },
            &signer,
            &mut phoenix_scratch,
        )?;
        if checks::token_balance(pool_phoenix)? != canonical_before + amount {
            return Err(PoolError::PhoenixWithdrawQueued.into());
        }

        let usdc_before = checks::token_balance(pool_usdc)?;
        let mut ember_scratch = ix::cpi::CpiScratch::<
            { ix::cpi::ember::EmberWithdraw::ACCOUNT_COUNT },
            { ix::cpi::ember::EmberWithdraw::MAX_DATA_LEN },
        >::new(ember_program);
        ix::cpi::ember::EmberWithdraw {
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
            ix::cpi::ember::EmberWithdrawArgs { amount: Some(amount) },
            &signer,
            &mut ember_scratch,
        )?;
        if checks::token_balance(pool_usdc)? != usdc_before + amount {
            return Err(PoolError::InvalidAccount.into());
        }
        Transfer {
            from: pool_usdc,
            to: destination_usdc,
            authority: pool,
            amount,
        }
        .invoke_signed(&signer)?;
        let amount = i64::try_from(amount).map_err(|_| PoolError::MathOverflow)?;
        phoenix::finish(pool, pool_trader, phoenix::Expected::money(-amount), None)
    }
}

#[inline(never)]
pub fn process(accounts: &[AccountInfo], args: &[u8]) -> ProgramResult {
    let args = WithdrawArgs::try_from_slice(args).map_err(|_| ProgramError::InvalidInstructionData)?;
    let [alias, user, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    checks::signer(alias)?;
    checks::owned_by_pool_program(user)?;
    let out = MoveOut::load(rest, &args)?;
    let pool_state = phoenix::sync(out.pool, out.pool_trader)?;
    let user_state = *UserAccount::load(&user.try_borrow_data()?)?;
    if &user_state.owner != alias.key() {
        return Err(PoolError::Unauthorized.into());
    }
    let free = if user_state
        .positions
        .iter()
        .all(|position| position.base_lots == 0)
    {
        i128::from(user_state.collateral)
    } else {
        let markets = market::read_markets(out.perp_asset_map, &pool_state)?;
        let margin = market::margin(&user_state, &pool_state, &markets, Clock::get()?.slot)?;
        (margin.equity - margin.initial).min(i128::from(user_state.collateral))
    };
    if i128::from(args.amount) > free {
        return Err(PoolError::InsufficientMargin.into());
    }
    out.pay(&pool_state, args.amount)?;

    let debited = i64::try_from(args.amount).map_err(|_| PoolError::MathOverflow)?;
    let mut pool_data = out.pool.try_borrow_mut_data()?;
    let pool_mut = Pool::load_mut(&mut pool_data)?;
    let mut user_data = user.try_borrow_mut_data()?;
    let user_mut = UserAccount::load_mut(&mut user_data)?;
    user_mut.collateral = user_mut
        .collateral
        .checked_sub(debited)
        .ok_or(PoolError::MathOverflow)?;
    pool_mut.total_collateral = pool_mut
        .total_collateral
        .checked_sub(debited)
        .ok_or(PoolError::MathOverflow)?;
    Ok(())
}
