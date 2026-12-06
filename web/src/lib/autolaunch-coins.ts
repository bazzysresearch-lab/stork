// The PQC narrative set launched one by one by the auto-launch job (lib/autolaunch.ts).
// Each coin links Solark's own X and the public news story its narrative comes from.
// Order here is the launch order.

export type AutoCoin = {
  key: string;
  name: string;
  symbol: string;
  description: string;
  source: string;
  /** image path on the site; default /pqc/<key>.png */
  image?: string;
  /** leave out the X link / the website link (not every launch fills every field) */
  noX?: boolean;
  noSite?: boolean;
};

export const SOLARK_X = "https://x.com/solarkdotfun";
/** the batch the job runs now; the first batch (pqc-2026-12) is kept below as PQC_BATCH_1 for the record */
export const AUTO_SET = "launchy-style-2026-12-b4";

export const PQC_BATCH_1: AutoCoin[] = [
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

// batch 2 (Baz, 2026-12-06 22:20 Beirut): different narratives, degen style, from this week's market news
export const DEGEN_BATCH_2: AutoCoin[] = [
  {
    key: "c35",
    name: "35 min candle",
    symbol: "35MIN",
    description:
      "btc nuked 13% in like 35 minutes friday night. one candle. thats the coin",
    source: "https://thecryptodesk.substack.com/p/the-crypto-desk-saturday-5-december",
  },
  {
    key: "fear8",
    name: "fear 8",
    symbol: "FEAR8",
    description:
      "fear and greed index hit 8. eight. out of a hundred. we are so back (we are not)",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
  },
  {
    key: "vague",
    name: "vagueposting",
    symbol: "VAGUE",
    description:
      "whole timeline spent the week vagueposting about a crypto break nobody could show. this coin is also vague",
    source: "https://thecryptodesk.substack.com/p/the-crypto-desk-saturday-5-december",
  },
  {
    key: "margin",
    name: "margin call szn",
    symbol: "MARGINSZN",
    description: "dont pick up the phone. lender calling. dont pick it up",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
    image: "/c/margin.jpg",
    noSite: true,
  },
  {
    key: "notsato",
    name: "NOT satoshi",
    symbol: "NOTSATO",
    description: "",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
    image: "/c/notsato.png",
    noX: true,
  },
  {
    key: "hike",
    name: "hike anyway",
    symbol: "HIKEANYWY",
    description: "jobs -6k\nfed: hike\nok",
    source: "https://thecryptodesk.substack.com/p/the-crypto-desk-saturday-5-december",
    image: "/c/hike.png",
  },
  {
    key: "sub1t",
    name: "lowercase trillion",
    symbol: "SUB1T",
    description: "btc not in the trilion club anymore lol",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
    image: "/c/sub1t.jpg",
    noX: true,
    noSite: true,
  },
  {
    key: "jic",
    name: "just in case",
    symbol: "JIC",
    description: "tiny bag. just in case. nfa",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
    image: "/c/jic.png",
    noSite: true,
  },
  {
    key: "exitdoor",
    name: "EXIT DOOR",
    symbol: "EXITT",
    description: "evryone at once lmao",
    source: "https://www.gtokentool.com/en/news/digest/2026-12-05",
    image: "/c/exitdoor.jpg",
  },
  {
    key: "cpimorn",
    name: "cpi morning",
    symbol: "CPIMORN",
    description: "gm. check chart. back to bed",
    source: "https://thecryptodesk.substack.com/p/the-crypto-desk-saturday-5-december",
    image: "/c/cpimorn.jpg",
    noX: true,
  },
];

// batch 3 (Baz, 2026-12-06 22:43 Beirut: memes about the Starknet community moving forward), messy degen style
export const STARKNET_BATCH_3: AutoCoin[] = [
  {
    key: "wesoback",
    name: "we so back",
    symbol: "WESOBACK",
    description: "starknet is dead (2023, 2024, 2025)\nstarknet is so back (now)",
    source: "https://coinpaper.com/39791/why-is-starknet-up-20-while-bitcoin-and-ethereum-crash",
    image: "/c/wesoback.jpg",
  },
  {
    key: "feltcute",
    name: "felt cute",
    symbol: "FELTCUTE",
    description: "cairo devs at 3am writing felt252 and shipping anyway. might delete later",
    source: "",
    image: "/c/feltcute.png",
    noSite: true,
  },
  {
    key: "stlbuildn",
    name: "still buildin",
    symbol: "STLBUILDN",
    description: "",
    source: "",
    image: "/c/stlbuildn.jpg",
    noX: true,
    noSite: true,
  },
  {
    key: "btcfiszn",
    name: "btcfi szn",
    symbol: "BTCFISZN",
    description: "btc on starknet doing stuff. stake it, lp it, whatever. szn",
    source: "",
    image: "/c/btcfiszn.png",
    noSite: true,
  },
  {
    key: "proveit",
    name: "prove it",
    symbol: "PROVEIT",
    description: "dont trust. verify the proof",
    source: "",
    image: "/c/proveit.jpg",
    noX: true,
    noSite: true,
  },
  {
    key: "nevrleft",
    name: "never left",
    symbol: "NEVRLEFT",
    description: "everyone left. we didnt. gm",
    source: "",
    image: "/c/nevrleft.png",
    noSite: true,
  },
  {
    key: "vaultszn",
    name: "VAULT szn",
    symbol: "VAULTSZN",
    description: "quantum vault chain coming, strk on both sides, no new token. bullish i guess",
    source: "https://www.theblock.co/news/ecosystems/2026-12-03-starkware-pitches-quantum-resistant-vault-replace-ethereum-starknets-settlement-layer-449655",
    image: "/c/vaultszn.jpg",
  },
];

// batch 4 (Baz, 2026-12-06 23:06 Beirut: "copy some launches from starklaunchy.fun"): Launchy feel
// (Title-case animal meme names, short tickers, photo pfps, no description/socials), own names + images.
export const AUTO_COINS: AutoCoin[] = [
  { key: "shades", name: "Shades", symbol: "SHADES", description: "", source: "", image: "/c/shades.jpg", noX: true, noSite: true },
  { key: "goosey", name: "Goosey", symbol: "GOOSEY", description: "", source: "", image: "/c/goosey.jpg", noX: true, noSite: true },
  { key: "toadly", name: "Toadly", symbol: "TOADLY", description: "", source: "", image: "/c/toadly.jpg", noX: true, noSite: true },
  { key: "pupperoni", name: "Pupperoni", symbol: "PUPRONI", description: "", source: "", image: "/c/pupperoni.jpg", noX: true, noSite: true },
];
