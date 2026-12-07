mod checks;
mod error;
mod instructions;
pub mod market;
pub mod math;
pub mod phoenix;
pub mod state;

pub use error::PoolError;
use phoenix_rise::ix::constants::compute_discriminant;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint};

pinocchio_pubkey::declare_id!("82Rp5NUG8AbYtBqEtXX7dGrVSQiwBn8rFSHCD1BoFRu4");

entrypoint!(process_instruction);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PoolInstruction {
    InitPool,
    SetConfig,
    OpenUser,
    Deposit,
    Withdraw,
    PlaceMarketOrder,
    Liquidate,
    FundInsurance,
    ClaimFees,
    Reconcile,
    CloseInsurancePosition,
    CloseAccount,
}

impl PoolInstruction {
    const ALL: [(Self, &'static str); 12] = [
        (Self::InitPool, "global:init_pool"),
        (Self::SetConfig, "global:set_config"),
        (Self::OpenUser, "global:open_user"),
        (Self::Deposit, "global:deposit"),
        (Self::Withdraw, "global:withdraw"),
        (Self::PlaceMarketOrder, "global:place_market_order"),
        (Self::Liquidate, "global:liquidate"),
        (Self::FundInsurance, "global:fund_insurance"),
        (Self::ClaimFees, "global:claim_fees"),
        (Self::Reconcile, "global:reconcile"),
        (Self::CloseInsurancePosition, "global:close_insurance_position"),
        (Self::CloseAccount, "global:close_account"),
    ];

    fn from_tag(tag: &[u8]) -> Option<Self> {
        Self::ALL
            .iter()
            .find(|(_, name)| tag == compute_discriminant(name))
            .map(|(ix, _)| *ix)
    }
}

pub fn process_instruction(_program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() < 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (tag, args) = data.split_at(8);
    match PoolInstruction::from_tag(tag).ok_or(ProgramError::InvalidInstructionData)? {
        PoolInstruction::InitPool => instructions::init_pool::process(accounts, args),
        PoolInstruction::SetConfig => instructions::set_config::process(accounts, args),
        PoolInstruction::OpenUser => instructions::open_user::process(accounts, args),
        PoolInstruction::Deposit => instructions::deposit::process(accounts, args),
        PoolInstruction::Withdraw => instructions::withdraw::process(accounts, args),
        PoolInstruction::PlaceMarketOrder => instructions::place_market_order::process(accounts, args),
        PoolInstruction::Liquidate => instructions::liquidate::process(accounts, args),
        PoolInstruction::FundInsurance => instructions::fund_insurance::process(accounts, args),
        PoolInstruction::ClaimFees => instructions::claim_fees::process(accounts, args),
        PoolInstruction::Reconcile => instructions::reconcile::process(accounts, args),
        PoolInstruction::CloseInsurancePosition => {
            instructions::close_insurance_position::process(accounts, args)
        }
        PoolInstruction::CloseAccount => instructions::close_account::process(accounts, args),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discriminators_match_vectors() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../testdata/vectors.json")).unwrap();
        for (_, name) in PoolInstruction::ALL {
            let short = name.trim_start_matches("global:");
            let expected = vectors["discriminators"][short].as_str().unwrap();
            let actual: String = compute_discriminant(name)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            assert_eq!(actual, expected, "{short}");
        }
    }

    #[test]
    fn program_id_and_pool_pda_match_vectors() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../../../testdata/vectors.json")).unwrap();
        let program_id = solana_pubkey::Pubkey::new_from_array(ID);
        assert_eq!(vectors["programId"].as_str().unwrap(), program_id.to_string());
        let (pool, bump) = solana_pubkey::Pubkey::find_program_address(&[state::POOL_SEED], &program_id);
        assert_eq!(
            vectors["pdas"]["pool"]["address"].as_str().unwrap(),
            pool.to_string()
        );
        assert_eq!(vectors["pdas"]["pool"]["bump"].as_u64().unwrap(), bump as u64);
    }
}
