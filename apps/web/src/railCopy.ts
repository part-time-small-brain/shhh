import type { Level, PrivacyLevel } from '@shhh/core'
import { MAGICBLOCK_LEVELS, type RailId } from '@shhh/rails'
import { relayerCreatesAccount } from './plans.ts'

const PROOF: Record<RailId, string> = {
  'privacy-cash': 'Proof made in this browser: yes',
  cloak: 'Proof made in this browser: yes, with proving files from storage.googleapis.com that the Cloak SDK checks against pinned hashes; Google sees your IP when they load',
  nimbus: "Proof made in this browser: yes, with Nimbus's prover served from this site and its proving keys from assets.api-v2.umbraprivacy.com, all checked against hashes pinned in the Nimbus SDK; Umbra's asset host sees your IP when they load",
  magicblock: "No proof: MagicBlock's API encrypts where the money goes, so this app can't check it, and its enclave (an Intel TDX TEE) decrypts it and schedules the payouts: you trust MagicBlock's API, hardware and operator",
}
const CROWD = {
  cloak: "Cloak's crowd is tiny: timing and amounts narrow you down much more than on Privacy Cash",
  nimbus: "Nimbus's crowd is small: timing and amounts narrow you down more than on Privacy Cash",
  magicblock: "MagicBlock's crowd is tiny: few deposits a day",
}
const PRIVACY_CASH_RELAYER =
  'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits'
const FUND_RPC = 'Wallet and private account use different RPC providers: yes'
const EXIT_RPC = "Exit withdrawals use a third RPC provider, apart from your wallet's and private account's: yes"
const MAGICBLOCK_EXIT_RPC = "Exit arrivals are checked on a third RPC host, apart from your wallet's and private account's: yes"
const RPC_CHECKS = [FUND_RPC, EXIT_RPC, MAGICBLOCK_EXIT_RPC]
export const SHARED_EXIT_RPC =
  "This app's exit RPC shares a provider with your wallet's or your private account's RPC: that provider sees the fresh wallet and your wallet or private account from the same IP and can link them, whatever the rail hides."
const FUND_SPONSOR =
  "Our sponsor sees your private account's trades and your IP, never your wallet, and logs neither (IPs held in memory for rate limits only)"
const EXIT_SPONSOR = 'Our sponsor sees your private account and your IP, never your wallet, and logs neither (IPs held in memory for rate limits only)'

export const FUND_CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [PROOF['privacy-cash'], FUND_RPC, PRIVACY_CASH_RELAYER, FUND_SPONSOR],
  cloak: [
    PROOF.cloak,
    FUND_RPC,
    "Private from the public, not from Cloak: your wallet registers this plan's viewing key with Cloak and signs every withdrawal request naming your private account, so Cloak knows your wallet funds it. Its relay screens each withdrawal and sees your IP and both sides",
    CROWD.cloak,
    "Each withdrawal asks Cloak for a screening quote naming your wallet and your private account, so Cloak's screening provider (likely Range, an analytics firm) gets both. The quote goes on-chain with a field we couldn't decode: whether it reveals your wallet is unchecked until our first mainnet run",
    FUND_SPONSOR,
  ],
  nimbus: [
    PROOF.nimbus,
    FUND_RPC,
    "Private from the public, not from Nimbus: each withdrawal asks Nimbus's context service for its proof data naming your Nimbus account and your private account's USDC account, so Nimbus can link your wallet to it. Its three guardian nodes each get a share of every transaction's viewing key, and its screener (CipherOwl and OFAC) checks your wallet and your private account. Its services see your IP",
    "Registering publicly ties your wallet to its Nimbus platform wallet, once per wallet. Every Nimbus plan from this wallet shares one Nimbus balance: what one plan leaves behind, a later plan can spend",
    CROWD.nimbus,
    FUND_SPONSOR,
  ],
  magicblock: [
    PROOF.magicblock,
    FUND_RPC,
    "Private from the public, not from MagicBlock: this browser asks MagicBlock's API (payments.magicblock.app) to build the transfer, naming your wallet, your private account and the amount, from your IP. MagicBlock says it screens with Range (an analytics firm) and blocks regions by IP",
    'Amounts are public: the parts that reach your private account add up to exactly your deposit minus 0.1%, so anyone can match the two by amount. That is why every MagicBlock plan is marked weak (red), whatever the speed',
    CROWD.magicblock,
    "Your wallet pays MagicBlock's setup charge of 0.00453928 SOL per transfer (its API reports 0.00203928)",
    FUND_SPONSOR,
  ],
}

export const EXIT_CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [PROOF['privacy-cash'], EXIT_RPC, PRIVACY_CASH_RELAYER, EXIT_SPONSOR],
  cloak: [
    PROOF.cloak,
    EXIT_RPC,
    "Private from the public, not from Cloak: your private account registers this plan's viewing key with Cloak and signs every withdrawal request naming the fresh wallet, so Cloak knows the link. Its relay sees your IP and both sides",
    CROWD.cloak,
    "Each withdrawal asks Cloak for a screening quote naming your private account and the fresh wallet, so Cloak's screening provider (likely Range, an analytics firm) gets both. The quote goes on-chain with a field we couldn't decode: whether it reveals your private account is unchecked until our first mainnet run",
    EXIT_SPONSOR,
  ],
  nimbus: [
    PROOF.nimbus,
    EXIT_RPC,
    "Registering is public: your private account's first Nimbus exit registers it with Nimbus, which marks it on-chain as a Nimbus user and ties it to its Nimbus platform wallet for good. One Nimbus account per private account: every Nimbus exit plan shares its balance",
    "Private from the public, not from Nimbus: its context service gets your private account's Nimbus identity and, with each withdrawal, the fresh wallet's USDC account and amount; its three guardian nodes each get a share of every transaction's viewing key; its screener (CipherOwl and OFAC) checks your private account and the fresh wallet; its relayer sees every withdrawal. So Nimbus knows private account → fresh wallet, and its services see your IP",
    "Your private account pays its own Nimbus fees and must hold about 0.003 SOL for its first exit (registration, deposit, rent for its platform wallet's USDC account, and a minimum the Nimbus SDK keeps back). That SOL comes from your wallet through Privacy Cash in the SOL step, which can itself link the two",
    CROWD.nimbus,
    EXIT_SPONSOR,
  ],
  magicblock: [
    PROOF.magicblock,
    MAGICBLOCK_EXIT_RPC,
    "Private from the public, not from MagicBlock: this browser asks MagicBlock's API (payments.magicblock.app) to build the transfer, naming your private account, the fresh wallet and the amount, from your IP, so MagicBlock and its enclave operator know private account → fresh wallet. MagicBlock says it screens with Range (an analytics firm) and blocks regions by IP",
    'Amounts are public: the parts that reach the fresh wallet add up to exactly your exit deposit minus 0.1%, so anyone can match the two by amount. That is why every MagicBlock exit is marked weak (red), whatever the speed',
    CROWD.magicblock,
    "Your private account pays MagicBlock's setup charge of 0.00453928 SOL plus the fee again on every MagicBlock exit, and needs at least 0.0055 SOL to start one. The SOL step's 0.01 SOL covers one MagicBlock exit, so expect a SOL step from your wallet through Privacy Cash before each, which can itself link the two",
    EXIT_SPONSOR,
  ],
}

export const FUND_COPY: Record<RailId, string> = {
  'privacy-cash':
    'Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, especially with Quickly.',
  cloak:
    "Your wallet deposits USDC into Cloak. Cloak's relay then pays round amounts that differ from your deposit to your private account. No on-chain link we know of yet: each withdrawal carries a screening-quote field we haven't decoded, so it may name your wallet. Amounts and timing can narrow it, and Cloak itself learns the link. Your wallet signs each withdrawal request, so keep the tab open and approve each one when it comes. Quickly only.",
  nimbus:
    "Your wallet registers with Nimbus once, a public transaction tying it to a Nimbus platform wallet, then deposits USDC. Nimbus's relayer then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, and Nimbus itself learns the link. Needs a wallet that signs version 1 transactions.",
  magicblock:
    "Your wallet sends USDC through MagicBlock's private payments: MagicBlock's enclave pays your private account in equal round parts at random times from its shared vault. No transaction names both, but amounts are public, the parts add up to your deposit minus 0.1% and the crowd is tiny, so this hides the link from a casual look only. MagicBlock itself learns the link.",
}

export const FUND_SEES: Record<RailId, { everyone: string; rail: string }> = {
  'privacy-cash': {
    everyone: 'Your deposit into Privacy Cash, which analytics firms label, and the payments out. No transaction names both your accounts.',
    rail: 'Both sides, and your IP address.',
  },
  cloak: {
    everyone: "Your deposit into Cloak, which analytics firms label, and the payment out. We know of no public link, but one field in each payment is undecoded and may name your wallet.",
    rail: 'Which wallet funds which private account, and your IP address. Its screening provider (likely Range) gets both addresses.',
  },
  nimbus: {
    everyone: 'A one-time registration tying your wallet to a Nimbus wallet, your deposit, which analytics firms label, and the payments out. No transaction names both your accounts.',
    rail: 'Which wallet funds which private account, and your IP address. Its screeners check both. All your Nimbus plans share one balance, and your wallet must sign version 1 transactions.',
  },
  magicblock: {
    everyone: 'Your deposit, which analytics firms label, and the payments out. No transaction names both your accounts, but the amounts match.',
    rail: "Your wallet, your private account, the amount and your IP address. We can't check where it sends the money: you trust its service and hardware.",
  },
}

export const FUND_APPROVALS: Record<RailId, string> = {
  'privacy-cash': "Your wallet asks 3 times: twice for this plan's key, once for the deposit. Keep this tab open until the last payment.",
  cloak: "Your wallet asks at least 5 times: twice for this plan's key, Cloak's registration, the deposit, then the payment a few minutes later. Keep this tab open.",
  nimbus: 'Your wallet asks 3 or 4 times: twice for your Nimbus key, its registration the first time, then the deposit. Keep this tab open until the last payment.',
  magicblock: 'Your wallet asks once, and pays a 0.00453928 SOL setup charge. You can close this tab afterwards.',
}

export const SCORE_WORDS: Record<Level, string> = { green: 'Strong', yellow: 'Fair', red: 'Weak' }

export function railFacts(rail: RailId): { tag: string; text: string } {
  return {
    'privacy-cash': { tag: 'Recommended', text: 'The biggest crowd, so the best privacy here. Its relayer sees both sides.' },
    cloak: { tag: 'Quickly only', text: 'Tiny crowd, and Cloak learns which private account is yours. Needs a one-time set-up first, and your wallet signs each payment.' },
    nimbus: { tag: 'Small crowd', text: 'Nimbus learns which private account is yours. Your wallet registers with it once, in public.' },
    magicblock: { tag: 'Always weak', text: 'Pays out with this tab closed, but the payments add up to your deposit, so anyone can match them.' },
  }[rail]
}

export const checksFor = (checklist: string[], sharedRpc: string | undefined) =>
  sharedRpc ? checklist.filter((item) => !RPC_CHECKS.includes(item)) : checklist

export const gasScore = (sharedRpc: string | undefined) =>
  sharedRpc
    ? `Privacy score: red. ${sharedRpc}`
    : "Privacy score: not measured, since we only track Privacy Cash's USDC deposits. Right away is red: anyone can match the two by timing. A 30 to 90 minute wait makes the match weaker, not safe."

export const exitNote = (rail: RailId, openPlans: readonly (RailId | undefined)[]) =>
  relayerCreatesAccount(rail, openPlans) ? "Creates the fresh wallet's USDC account" : 'Fresh wallet needs a USDC account'

export const TRADE_OFF: Record<RailId, { text: string; tone?: Level }> = {
  'privacy-cash': { text: 'Biggest crowd' },
  cloak: { text: 'Cloak learns the link, tiny crowd' },
  nimbus: { text: 'Nimbus learns the link, small crowd' },
  magicblock: { text: 'Always red: amounts match, MagicBlock learns the link', tone: 'red' },
}

export const UNAVAILABLE: Partial<Record<RailId, string>> = { nimbus: "Needs Umbra's gateway token" }

export const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'max', label: 'Quietly', spacing: '5 payments over 2.5 to 7.5 hours' },
  { level: 'fast', label: 'Quickly', spacing: '1 payment in 1 to 3 minutes' },
]

const span = (ms: number) => (ms < 7_200_000 ? `${ms / 60_000} minutes` : `${ms / 3_600_000} hours`)

export function spacing(rail: RailId, level: PrivacyLevel): string | undefined {
  if (rail !== 'magicblock') return LEVELS.find((option) => option.level === level)?.spacing
  const { split, minDelayMs, maxDelayMs } = MAGICBLOCK_LEVELS[level]
  return `${split} equal parts at random times ${span(minDelayMs)} to ${span(maxDelayMs)} after the deposit`
}
