export const DOCS_URL = 'https://docs.shhh.markets'

export const HERO = {
  title: 'Keep your trades to yourself.',
  lede: 'Trade perps and prediction markets on Solana without tying them to your wallet.',
  status: 'Not audited. Privacy from the public, not from the law.',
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
  { what: 'Your deposit into a privacy service', note: 'It’s on a public blockchain.' },
  { what: 'What your private accounts trade', note: 'We hide who is trading, not what.' },
  { what: 'Amounts and timing', note: 'They can hint at who you are. The app shows you more before you send.' },
  { what: 'The services behind it', note: 'They see what they need to do their part. The docs say who sees what.' },
]

export const CUSTODY = [
  'Perps funds sit in a program on Solana. Only your private account can withdraw yours, and withdrawals can’t be paused.',
  'We hold the one key that can upgrade that program. Nobody outside the team has audited it.',
  'Predictions sit in your second private account, under the market’s own rules.',
]

export const REGIONS =
  'Not available in the US, Canada, the UK and other restricted places, and predictions are open in fewer places still. Don’t use a VPN to get around that.'
