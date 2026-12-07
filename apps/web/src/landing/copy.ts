export const DOCS_URL = 'https://docs.shhh.markets'

export const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'rails', label: 'Rails' },
  { id: 'safety', label: 'Safety' },
]

export const HERO = {
  status: 'Not audited · capped deposits',
  title: 'Trade on Solana without tying the trades to your wallet',
  lede: 'Fund a private account through a privacy rail, then trade from it: perps on Phoenix from a shared pool, prediction markets on World from a second private account.',
  tagline: 'Privacy from the public, not from the law.',
}

export const FLOW = {
  wallet: [
    { name: 'Your wallet', note: 'Deposits USDC into a rail. Never trades' },
    { name: 'Privacy rail', note: 'Pays round amounts, later' },
  ],
  alias: [
    { name: 'Private account', note: 'Derived in your browser, lives in the tab' },
    { name: 'Pool program', note: 'Holds collateral and positions per account' },
    { name: 'Venues', note: 'Phoenix sees one trader, the pool. World sees a second private account' },
  ],
  gap: 'No transaction links the two sides directly (Cloak: none we know of yet). Amounts and timing can still narrow the link; every plan’s score says by how much.',
}

export const STEPS = [
  {
    title: 'Connect and derive',
    text: 'Your browser checks your wallet against OFAC’s list, then your wallet signs one message, twice. The signature becomes a private account that lives only in this tab.',
  },
  {
    title: 'Fund through a rail',
    text: 'Pick a rail and a level: Fast, Balanced or Max. Before you confirm you see every payment, its fee, when it lands and a privacy score.',
  },
  {
    title: 'Trade perps and predictions',
    text: 'Your private account trades SOL and BTC perps through the pool’s one shared Phoenix account. A second private account trades World prediction markets. Our sponsors pay fees and rent, so trading needs no SOL.',
  },
  {
    title: 'Exit to a fresh wallet',
    text: 'Withdraw from the pool and exit through a rail to a fresh wallet, or straight to it, which links the two on-chain. Exits to your wallet, its funder, or an address they paid to open are blocked.',
  },
]

export const HOSTED_SCORE =
  'On our hosted app one RPC provider (Helius) serves every side, so every plan scores red. A self-hosted app with a separate provider per side gets the crowd-based scores below.'

export const RAILS = [
  {
    name: 'Privacy Cash',
    levels: 'Fast, Balanced, Max',
    learns: 'Its relayer sees both sides',
    crowd: 'Its USDC pool, the largest',
    score: 'Depends on its crowd',
  },
  {
    name: 'Cloak',
    levels: 'Fast, Balanced to fund; all three to exit',
    learns: 'Cloak reads every note of a plan',
    crowd: 'Tiny',
    score: 'Mostly red',
    tone: 'red',
  },
  {
    name: 'Umbra (Nimbus)',
    levels: 'Fast, Balanced, Max',
    learns: 'Umbra’s context service and guardians',
    crowd: 'Small',
    score: 'Narrows you down more than Privacy Cash',
    off: 'Off until the app is built with Umbra’s gateway token',
  },
  {
    name: 'MagicBlock',
    levels: 'Fast, Balanced, Max',
    learns: 'MagicBlock’s API and enclave',
    crowd: 'Tiny',
    score: 'Always red: the parts add up to the deposit minus 0.1%',
    tone: 'red',
  },
] satisfies { name: string; levels: string; learns: string; crowd: string; score: string; tone?: 'red'; off?: string }[]

export const PUBLIC = [
  ['Your wallet’s deposit into a rail', 'Everyone. Analytics firms label it as privacy-pool exposure'],
  ['Your private account’s collateral and positions', 'Everyone. Who owns it is hidden'],
  ['The pool’s total position on Phoenix', 'Everyone'],
  ['The exit: a rail deposit, or a direct transfer to the wallet you name', 'Everyone. A direct exit links the two on-chain'],
  ['SOL your wallet sends through Privacy Cash for a rail exit’s fee', 'Everyone. Amount and timing can link the two'],
]

export const WATCHERS = [
  ['Our servers', 'Never your wallet. The sponsor sees your private account and your IP, and logs neither (IPs held in memory for rate limits only)'],
  ['The rail', 'Your IP and both sides of what it relays. Cloak, Umbra and MagicBlock learn which wallet funded which private account'],
  ['Each RPC provider', 'Your IP with the side it serves: your wallet, your private account, or an exit’s destination. On our hosted app one provider (Helius) serves every side, so it can link them and every plan scores red'],
  ['Screening services', 'Cloak’s (likely Range) and Umbra’s (CipherOwl) get your wallet and your private account. MagicBlock says it screens with Range'],
  ['Proving-file hosts', 'Your IP when Cloak’s files load from Google, or Umbra’s from its asset host'],
  ['Phoenix', 'One trader: the pool'],
]

export const SAFETY = [
  {
    title: 'Only you can withdraw',
    text: 'The pool program holds the funds. Only your private account can withdraw them, withdrawals can’t be paused, and no admin or keeper action moves them. One key could: the program’s upgrade authority, which can replace its code. The app sends withdrawals through our sponsor, so they wait while it is down.',
  },
  {
    title: 'Caps',
    text: 'Deposits stop at a per-account cap and a pool cap. The pool launches with $50 per account and $500 in total; the admin can change both.',
  },
  {
    title: 'Insurance',
    text: 'Bad debt is written off against an insurance fund. If it drops below zero, new orders and deposits pause; withdrawals don’t.',
  },
  {
    title: 'Liquidations by anyone',
    text: 'Margin uses Phoenix’s on-chain mark, never a price from the app. Anyone with a pool account can liquidate an unhealthy one and earn half the liquidation fee; the other half goes to insurance. Our server includes a bot that does.',
  },
  {
    title: 'Not audited',
    text: 'Internal review and tests against Phoenix’s mainnet programs, including a random-sequence solvency check. No external audit yet.',
  },
]

export const FAQ = [
  {
    question: 'Does it hide me from everyone?',
    answer:
      'No. It is privacy from the public, not from the law. It hides which wallet owns which private account from people reading the chain. Rails, RPC providers and our sponsor each see part of it, and amounts and timing can narrow the link: every plan shows its score before you confirm.',
  },
  {
    question: 'What does the rail learn?',
    answer:
      'Every rail sees both sides. Privacy Cash’s relayer sees your IP with your deposit and each payment to your private account. Cloak, Umbra and MagicBlock learn which wallet funded which private account.',
  },
  {
    question: 'Do I need SOL?',
    answer:
      'Your wallet needs a little for its rail deposit (0.002 to 0.0055 SOL, by rail). Trading needs none: our sponsor pays fees and rent. A rail exit needs SOL in the private account, so your wallet sends 0.03 to 0.05 SOL through Privacy Cash and 0.01 reaches it. That step can link the two by amount and timing, and the app says so.',
  },
  {
    question: 'What if the site goes down?',
    answer:
      'The funds stay in the pool program, and it never pauses withdrawals. The app sends withdrawals through our sponsor, so they wait while it is down or out of SOL.',
  },
  {
    question: 'Which wallets work?',
    answer:
      'Any Solana browser wallet that supports Wallet Standard, signs messages and transactions, and gives the same signature each time it signs the same message (the app checks). Umbra also needs one that signs version 1 transactions.',
  },
  {
    question: 'What does it cost?',
    answer:
      'Phoenix’s taker fee and a protocol fee of at most 0.1% on each fill, plus the rail’s fee, shown on each plan before you confirm. A liquidation also takes up to 1% of the value it closes: half to whoever liquidates, half to insurance. Network fees for trading are sponsored.',
  },
  {
    question: 'Where is it available?',
    answer:
      'Not in, or to residents or citizens of, the United States, Canada, the United Kingdom, Cuba, Iran, North Korea, Syria, Russia, Belarus, Crimea, Donetsk, Luhansk or the occupied parts of Kherson and Zaporizhzhia. Don’t use a VPN to hide where you are: our servers refuse requests from blocked regions, and shhh offers no way around that.',
  },
]
