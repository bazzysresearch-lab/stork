// The PQC narrative set launched one by one by the auto-launch job (lib/autolaunch.ts).
// Each coin links Solark's own X and the public news story its narrative comes from.
// Order here is the launch order.

export type AutoCoin = { key: string; name: string; symbol: string; description: string; source: string };

export const SOLARK_X = "https://x.com/solarkdotfun";
export const AUTO_SET = "pqc-2026-12";

export const AUTO_COINS: AutoCoin[] = [
  {
    key: "hvault",
    name: "Hash Vault",
    symbol: "HVAULT",
    description:
      "StarkWare pitched a quantum-resistant 'vault' chain built on hash-based signatures to settle Starknet instead of Ethereum. A fan coin for the vault narrative. Not affiliated with StarkWare.",
    source: "https://www.theblock.co/news/ecosystems/2026-12-03-starkware-pitches-quantum-resistant-vault-replace-ethereum-starknets-settlement-layer-449655",
  },
  {
    key: "gdelay",
    name: "Guardian Delay",
    symbol: "GDELAY",
    description:
      "Withdrawal delays where you or a guardian can cancel a suspicious transfer before it lands: the safety net in the post-quantum settlement proposal. A meme for the undo button crypto never had.",
    source: "https://cryptobriefing.com/starkware-quantum-resistant-vault-starknet-settlement/",
  },
  {
    key: "flcntx",
    name: "Falcon Tx",
    symbol: "FLCNTX",
    description:
      "Starknet ran an experimental mainnet transaction signed with Falcon-512, a lattice-based post-quantum signature. A coin for the first quantum-safe signature flying on Starknet.",
    source: "https://coinpaper.com/39791/why-is-starknet-up-20-while-bitcoin-and-ethereum-crash",
  },
  {
    key: "sposed",
    name: "Superposed",
    symbol: "SPOSED",
    description:
      "STRK went up while Bitcoin and Ethereum went down on the quantum scare. Up and down at the same time: the superposition meme of the week.",
    source: "https://coinpaper.com/39791/why-is-starknet-up-20-while-bitcoin-and-ethereum-crash",
  },
  {
    key: "redq",
    name: "Red Alert Qubit",
    symbol: "REDQ",
    description:
      "The NSA urged an immediate move to post-quantum cryptography, big tech backed it, and Bitcoin dropped double digits. A coin for the week crypto went to red alert.",
    source: "https://decrypt.co/384455/bitcoin-plunges-double-digits-as-big-tech-urges-switch-to-post-quantum-cryptography",
  },
  {
    key: "latcat-d",
    name: "lattice cat",
    symbol: "LATCAT",
    description:
      "cat sits on the lattice. falcon, ml-dsa, whatever. quantum computer cant touch him. every chain is moving here btw",
    source: "https://decrypt.co/384554/from-bitcoin-to-zcash-how-crypto-projects-are-moving-to-go-quantum-safe",
  },
  {
    key: "dormkey-d",
    name: "sleepy keys",
    symbol: "DORMKEY",
    description:
      "old coins with their pubkeys just sitting out in the open since forever. q day shows up and they get yoinked. wake up anon",
    source: "https://www.blockrise.com/en/resources/quantum-computing-and-bitcoin",
  },
  {
    key: "qclock-d",
    name: "q day clock",
    symbol: "QCLOCK",
    description:
      "tick tock. btc devs got till end of jan, sol till march, eth pq devnet goes live dec 8. clocks running",
    source: "https://forklog.com/en/week-in-review-bitcoin-drops-to-41000-as-u-s-authorities-urge-move-to-post-quantum-cryptography/",
  },
  {
    key: "kshield-d",
    name: "keccak shield",
    symbol: "KSHIELD",
    description:
      "eth researchers say keccak-256 holds up vs quantum. hash go brrr. shield up",
    source: "https://www.theblock.co/news/ecosystems/2026-12-03-starkware-pitches-quantum-resistant-vault-replace-ethereum-starknets-settlement-layer-449655",
  },
  {
    key: "hndl-d",
    name: "harvest now",
    symbol: "HNDL",
    description:
      "they recording ur encrypted stuff today and decrypting it later when the quantum box shows up. harvest szn",
    source: "https://en.wikipedia.org/wiki/Harvest_now,_decrypt_later",
  },
];
