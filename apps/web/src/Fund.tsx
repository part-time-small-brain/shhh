import { type AliasSigner, planFunding, type PrivacyLevel } from '@nameless/core'
import { MAGICBLOCK_LEVELS, openJournal, planMagicBlock, type RailId } from '@nameless/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, USDC_MINT } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, KEY_BASE_PATH, NIMBUS_GATEWAY_TOKEN, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview } from './PlanPreview.tsx'
import { fundingRails, fundingRefusal, usdcAccountSetup } from './plans.ts'
import { mainRailOwner } from './railOwners.ts'
import { RAILS } from './rails.ts'
import { LEVELS, message, usePlans } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const SPONSOR = [
  "Our sponsor sees your private account's trades and your IP, never your wallet, and logs neither (IPs held in memory for rate limits only)",
]
const CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [
    'Proof made in this browser: yes',
    'Wallet and private account use different RPC hosts: yes',
    'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
    ...SPONSOR,
  ],
  cloak: [
    'Proof made in this browser: yes, with proving files from storage.googleapis.com that the Cloak SDK checks against pinned hashes; Google sees your IP when they load',
    'Wallet and private account use different RPC hosts: yes',
    "Private from the public, not from Cloak: your wallet registers this plan's viewing key with Cloak and signs every withdrawal request naming your private account, so Cloak knows your wallet funds it. Its relay screens each withdrawal and sees your IP and both sides",
    "Cloak's crowd is tiny (about $1,400 USDC in the pool on 2026-12-05): timing and amounts narrow you down much more than on Privacy Cash",
    "Each withdrawal asks Cloak for a screening quote naming your wallet and your private account, so Cloak's screening provider (likely Range, an analytics firm) gets both. The quote goes on-chain with a field we couldn't decode: whether it reveals your wallet is unchecked until our first mainnet run",
    ...SPONSOR,
  ],
  nimbus: [
    "Proof made in this browser: yes, with Nimbus's prover served from this site and its proving keys from assets.api-v2.umbraprivacy.com, all checked against hashes pinned in the Nimbus SDK; Umbra's asset host sees your IP when they load",
    'Wallet and private account use different RPC hosts: yes',
    "Private from the public, not from Nimbus: each withdrawal asks Nimbus's context service for its proof data naming your Nimbus account and your private account's USDC account, so Nimbus can link your wallet to it. Its three guardian nodes each get a share of every transaction's viewing key, and its screener (CipherOwl and OFAC) checks your wallet and your private account. Its services see your IP",
    "Registering publicly ties your wallet to its Nimbus platform wallet, once per wallet. Every Nimbus plan from this wallet shares one Nimbus balance: what one plan leaves behind, a later plan can spend",
    "Nimbus's crowd is small (about $150k to $230k in the pool and some 76 transactions a day in early December 2026): timing and amounts narrow you down more than on Privacy Cash",
    ...SPONSOR,
  ],
  magicblock: [
    "No proof: MagicBlock's API encrypts where the money goes, so this app can't check it, and its enclave (an Intel TDX TEE) decrypts it and schedules the payouts: you trust MagicBlock's API, hardware and operator",
    'Wallet and private account use different RPC hosts: yes',
    "Private from the public, not from MagicBlock: this browser asks MagicBlock's API (payments.magicblock.app) to build the transfer, naming your wallet, your private account and the amount, from your IP. MagicBlock says it screens with Range (an analytics firm) and blocks regions by IP",
    'Amounts are public: the parts that reach your private account add up to exactly your deposit minus 0.1%, so anyone can match the two by amount. That is why every MagicBlock plan scores red, whatever the level',
    "MagicBlock's crowd is tiny (about $2,750 in its USDC vault and some 20 deposits a day in early December 2026)",
    "Your wallet pays MagicBlock's setup charge of 0.00453928 SOL per transfer (its API reports 0.00203928)",
    ...SPONSOR,
  ],
}
const COPY: Record<RailId, string> = {
  'privacy-cash':
    'Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, especially with Fast.',
  cloak:
    "Your wallet deposits USDC into Cloak. Cloak's relay then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, and Cloak itself learns the link. Your wallet signs each withdrawal request, so keep the tab open and approve each one when it comes. Fast and Balanced only.",
  nimbus:
    "Your wallet registers with Nimbus once, a public transaction tying it to a Nimbus platform wallet, then deposits USDC. Nimbus's relayer then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, and Nimbus itself learns the link. Needs a wallet that signs version 1 transactions. Funding only: exits don't offer Nimbus.",
  magicblock:
    "Your wallet sends USDC through MagicBlock's private payments: MagicBlock's enclave pays your private account in equal round parts at random times from its shared vault. No transaction names both, but amounts are public, the parts add up to your deposit minus 0.1% and the crowd is tiny, so this hides the link from a casual look only. MagicBlock itself learns the link. Funding only: exits don't offer MagicBlock.",
}
const CLOAK_LEVELS: PrivacyLevel[] = ['fast', 'balanced']
const span = (ms: number) => (ms < 7_200_000 ? `${ms / 60_000} minutes` : `${ms / 3_600_000} hours`)
const magicBlockSpacing = (level: PrivacyLevel) => {
  const { split, minDelayMs, maxDelayMs } = MAGICBLOCK_LEVELS[level]
  return `${split} equal parts at random times ${span(minDelayMs)} to ${span(maxDelayMs)} after the deposit lands, paid by MagicBlock whether this tab is open or not`
}

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journal = openJournal('nameless-funding')

const hasUsdcAccount = async (alias: Address) => Boolean(await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT))))

const openSession = async (main: MainWallet, alias: Address, plan: string, rail: RailId) => {
  const refused = await fundingRefusal(rail, () => hasUsdcAccount(alias))
  if (refused) throw new Error(refused)
  return RAILS[rail].open(mainRailOwner(main), {
    connections: { owner, recipient },
    keyBasePath: KEY_BASE_PATH,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })
}

async function sponsorUsdcAccount(alias: AliasSigner) {
  const sponsor = await sponsorSigner()
  await sendSponsored([
    await openUser(alias, sponsor),
    await createAta(sponsor, alias.address, USDC_MINT),
    lockCloseAuthority(alias, await ata(alias.address, USDC_MINT), (await poolKeys()).pool),
  ])
}

export function Fund({ main, aliasSigner }: { main: MainWallet; aliasSigner: AliasSigner }) {
  const alias = aliasSigner.address
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof usdcAccountSetup>>>()
  const [setupError, setSetupError] = useState<string>()
  const [settingUp, setSettingUp] = useState(false)
  const [sponsored, setSponsored] = useState(0)
  const [amount, setAmount] = useState('')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [privacyLevel, setLevel] = useState<PrivacyLevel>('balanced')
  const funding = usePlans(journal, {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    to: alias,
    open: (plan, planRail) => openSession(main, alias, plan, planRail),
  })
  const { draft, busy, ready, idle, status } = funding
  const deposit = parseAmount(amount, 6)
  const levels = LEVELS.filter((option) => rail !== 'cloak' || CLOAK_LEVELS.includes(option.level))

  useEffect(() => {
    let live = true
    setSetup(undefined)
    setSetupError(undefined)
    usdcAccountSetup(rail, () => hasUsdcAccount(alias)).then(
      (value) => {
        if (live) setSetup(value)
      },
      (error: unknown) => {
        if (live) setSetupError(message(error))
      },
    )
    return () => {
      live = false
    }
  }, [rail, alias, sponsored])

  function setUpForCloak() {
    setSettingUp(true)
    setSetupError(undefined)
    void sponsorUsdcAccount(aliasSigner)
      .then(() => setSponsored((count) => count + 1), (error: unknown) => setSetupError(message(error)))
      .finally(() => setSettingUp(false))
  }

  return (
    <section>
      <h2>Fund privately</h2>
      <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" />
      {idle && (
        <>
          <div className="row">
            {fundingRails(NIMBUS_GATEWAY_TOKEN).map((id) => (
              <button
                key={id}
                className={id === rail ? 'selected' : ''}
                disabled={busy}
                onClick={() => {
                  setRail(id)
                  if (id === 'cloak' && !CLOAK_LEVELS.includes(privacyLevel)) setLevel('balanced')
                  funding.clearDraft()
                }}
              >
                {RAILS[id].name}
              </button>
            ))}
          </div>
          <p>
            {COPY[rail]} Your deposit itself is public and analytics firms label it as a privacy-pool deposit.
          </p>
          {setup === 'sponsor' && (
            <p>
              Cloak needs your private account to have a USDC account already. Our sponsor can create it together with
              your pool account and lock it so only the pool program could close it: no SOL from you, and your wallet stays
              out of it. The set-up is public and Cloak's crowd is tiny, so its timing can narrow you down: do it well
              before you deposit.{' '}
              <button disabled={busy || settingUp} onClick={setUpForCloak}>
                {settingUp ? 'Setting up…' : 'Set up for Cloak'}
              </button>
            </p>
          )}
          {setupError && <p className="error">{setupError}</p>}
          <input
            placeholder="USDC to deposit"
            value={amount}
            disabled={busy}
            onChange={(event) => {
              setAmount(event.target.value)
              funding.clearDraft()
            }}
          />
          <div className="row">
            {levels.map((option) => (
              <button
                key={option.level}
                className={option.level === privacyLevel ? 'selected' : ''}
                disabled={busy}
                onClick={() => {
                  setLevel(option.level)
                  funding.clearDraft()
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{rail === 'magicblock' ? magicBlockSpacing(privacyLevel) : LEVELS.find((option) => option.level === privacyLevel)?.spacing}</p>
          {!draft && (
            <button
              disabled={busy || !ready || !deposit}
              onClick={() => funding.preview(rail, deposit!, (terms) => (rail === 'magicblock' ? planMagicBlock(deposit!, privacyLevel) : planFunding(deposit!, privacyLevel, terms)))}
            >
              Preview fees and timing
            </button>
          )}
          {draft && (
            <>
              <PlanPreview plan={draft} checklist={CHECKLISTS[draft.rail]} />
              <button disabled={busy || !ready} onClick={() => funding.start(draft)}>
                Deposit {usd(draft.deposit)} into {RAILS[draft.rail].name} and start
              </button>
            </>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
