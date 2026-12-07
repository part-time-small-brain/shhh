export const DOCS_URL = 'https://docs.shhh.markets'

export const HERO = {
  title: 'Keep your trades to yourself.',
  lede: 'Trade perps and prediction markets on Solana without tying them to your wallet.',
  status: 'Not audited, perps deposits capped. Privacy from the public, not from the law.',
}

export const SCENE_ALT =
  'An engraved portrait of a woman with a sharp bob covering her eyes, a finger to her orange lips. Scrolling goes through her lips to lanes of payments, where one orange payment blends in with the rest.'

export const LABELS = {
  deposit: 'Your wallet’s deposit',
  service: 'Privacy service',
  accounts: 'Private accounts',
  pool: 'The pool',
  market: 'The market',
}

export const CAPTIONS = [
  { title: 'Your wallet pays in.', text: 'Anyone can see this part.' },
  { title: 'It joins everyone else’s.', text: 'A privacy service holds the money together and pays it out later, in round amounts.' },
  { title: 'Now find yours.', text: 'No transaction we know of links your wallet to your private account. Amounts and timing can still give hints, above all where few people use the service.' },
  { title: 'The market sees one trader.', text: 'Perps trade from one shared pool, next to everyone else. Predictions use a second private account of your own.' },
]

export const PUBLIC = [
  { what: 'Your deposit into a privacy service', note: 'It’s public, and analytics firms label it.' },
  { what: 'What your private accounts trade', note: 'We hide who is trading, not what.' },
  { what: 'Amounts and timing', note: 'They can hint at who you are. Some services have few users. You see how well each payment blends in before you send it, and weak ones are marked.' },
  { what: 'A small top-up when you cash out', note: 'Cashing out privately can need a little SOL from your wallet first. That step can link the two.' },
  { what: 'The privacy service sees both sides', note: 'Our own servers never see your wallet. They do see your private account and IP address, and log neither.' },
  { what: 'Our RPC provider sees both sides', note: 'On our hosted app one RPC provider serves your wallet and your private accounts, so it can link them from your IP address, and every plan is marked weak. A self-hosted app with a separate provider per side is scored on its crowd instead.' },
]

export const CUSTODY = [
  'For perps, a program on Solana holds the funds, and only your private account can withdraw yours. Withdrawals can’t be paused, though the app needs our sponsor online to send them.',
  'One key could change that: ours, which can upgrade the program. Nobody outside the team has audited it, so it launches with a $50 limit per account.',
  'Prediction positions sit in your second private account. The market’s operator settles them and can move them, and the stablecoin they pay out in can be frozen.',
]

export const REGIONS =
  'Not available in the US, Canada, the UK and other restricted places, and predictions are open in fewer places still. Don’t use a VPN to get around that.'
