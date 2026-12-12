/**
 * $GLOAM buybacks, one entry per round, shown on /token#buybacks.
 *
 * Every number here is read from Robinhood Chain logs: the $GLOAM Transfer
 * events of the buy transactions (into the treasury) and of the burn
 * transaction (treasury to 0x...dEaD). Amounts are exact token amounts as
 * decimal strings (18 decimals), so nothing is rounded until it is shown.
 *
 * A round can also burn $GLOAM the treasury already held from Gloam's fees
 * (cash-out fees taken in $GLOAM by the vault, and private swap leftovers).
 * That is `fromFees`: bought + fromFees = burned + toTreasury.
 *
 * Add a round only once its transactions are final on chain, and check the
 * sums before committing. Never add a planned round.
 */

/** The burn address. Nothing can move tokens out of it. */
export const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD" as const;

/** Gloam's treasury: the cash-out fee recipient on every mainnet vault, and the wallet that runs buybacks. */
export const TREASURY_ADDRESS = "0xB3900ac9350903218e4c7597bAb0f008F01B30B8" as const;

/** $GLOAM on Robinhood Chain mainnet (4663). */
export const GLOAM_TOKEN = "0xDcD885F5c60b3aD49F6D58718696417314e8724d" as const;

export type BuybackEntry = {
  /** UTC day of the burn, YYYY-MM-DD. */
  date: string;
  chainId: 4663;
  /** The burn transaction (treasury to the burn address). */
  txHash: `0x${string}`;
  /** The market buys that delivered $GLOAM to the treasury for this round. */
  buyTxs: `0x${string}`[];
  /** $GLOAM bought from the market in buyTxs. */
  gloamBought: string;
  /** $GLOAM the treasury already held from Gloam's fees, burned in the same round. */
  fromFees: string;
  /** $GLOAM sent to the burn address in txHash. */
  burned: string;
  /** $GLOAM kept by the treasury from this round. */
  toTreasury: string;
  note: string;
};

const ALL_BURNED = "This round was 100% burned, topped up by the founder. From the next round, half is burned and half goes to the treasury.";

export const BUYBACKS: BuybackEntry[] = [
  {
    date: "2026-10-31",
    chainId: 4663,
    txHash: "0x4ed0e963486d72b4444236428a74732db37d6977145834a8ccf924c26af1dd6b",
    buyTxs: [
      "0xaad00d08120a2beea08bdc6a95f652d0fb2c4281622bfd7c177e57a516148e42",
      "0x2074dde28528f5f7866d1a56423788cfc18c4095af5f24e67125fdfd1dfba5d7",
    ],
    gloamBought: "182.291706688010298849",
    fromFees: "0.72290939923898762",
    burned: "183.014616087249286469",
    toTreasury: "0",
    note: ALL_BURNED,
  },
  {
    date: "2026-11-06",
    chainId: 4663,
    txHash: "0x59831426fa7d82fa4e46ddf4fee3125404e844f400f9a94fcd7c24a128622d5c",
    buyTxs: ["0x41cd6152ce684438d60632120c7bbb292e61101954ea397ddd70eb4cea999b3c"],
    gloamBought: "417.411671514803301463",
    fromFees: "0.614170418595236556",
    burned: "418.025841933398538019",
    toTreasury: "0",
    note: ALL_BURNED,
  },
  {
    date: "2026-11-13",
    chainId: 4663,
    txHash: "0xde41b1a590bb601a55fd5432ca4f07395d02fa0ff82b0ce5a0ff1000d4c265ea",
    buyTxs: [
      "0x3ada381e289db27e7a5e0a797ab76b1f00499094771b78081f50a87ee76bc086",
      "0xda74bdd6193d65fc49fe66f6db85eb178ab5162d6b13e8e1f82a9914f8dcfddf",
      "0x47694afebb80ca2d702ec6926b593d67854cf2ff3caa8ce4abbf888ed145c70a",
      "0x154d78bc934a401f229307257ce180416d81d40044bf91dd03366efb22dc9d21",
    ],
    gloamBought: "508.645917237211476998",
    fromFees: "35.228812734155313136",
    burned: "543.874729971366790134",
    toTreasury: "0",
    note: "This round was 100% burned: all of the week's fees on Robinhood Chain and Base, plus a founder top-up.",
  },
  {
    date: "2026-11-20",
    chainId: 4663,
    txHash: "0xf0c8d99c8703e2ab9afe767dc4c2796b1b39ca77a8ee71fcf6264875746e0001",
    buyTxs: [
      "0xc209bc27989d6ab8e3e7a19b28330dfa0acddaba00bd61633176727b5c69688e",
      "0x146317fa2bb774d459e4602a999a4859ee055f5b6fd09de3f01490818bd61e8f",
      "0x6835668d2cd5af6583cde8b82112988a1c5abc43eddc45e2b84fe5e0eeca72d0",
    ],
    gloamBought: "341.747029369516057441",
    fromFees: "0",
    burned: "341.747029369516057441",
    toTreasury: "0",
    note: "This round was 100% burned: all of the week's fees on Robinhood Chain and Base, plus a founder top-up.",
  },
  {
    date: "2026-11-27",
    chainId: 4663,
    txHash: "0x520f6a1e57abcfa1ec21f476618793b7dc88ad010a41e9e17125d0fc091e27c8",
    buyTxs: ["0x520f6a1e57abcfa1ec21f476618793b7dc88ad010a41e9e17125d0fc091e27c8"],
    gloamBought: "552.700635148922003812",
    fromFees: "0",
    burned: "552.700635148922003812",
    toTreasury: "0",
    note: "This round was a founder top-up only, bought straight into the burn address, so the buy and the burn are one transaction. The week's fees stay in the treasury for the next round.",
  },
  {
    date: "2026-12-04",
    chainId: 4663,
    txHash: "0x8aab5b670ecb43d2344b2106875c667f4d8032f740dbe317d2ff339b1713b2f6",
    buyTxs: ["0xc78d7d97fd3a0cdce8d95d881a1e167e0715f40555c12a6f7b82bd1355b9b29a"],
    gloamBought: "281.988535094221185202",
    fromFees: "0",
    burned: "281.98853571780193904",
    toTreasury: "0",
    note: "This round was a founder top-up only, bought and sent to the burn address from the founder's wallet. Gloam's fees stay in the treasury.",
  },
  {
    date: "2026-12-12",
    chainId: 4663,
    txHash: "0x0d441e3b7ac671099425614405b9e382303144fc7dbc3f0e1371d285d7c18d74",
    buyTxs: ["0x2f2370fb06ffafff0181c9910974551fe8446194268316e20745a9678ef6b9f3"],
    gloamBought: "316.19035386181739041",
    fromFees: "0",
    burned: "316.19035386181739041",
    toTreasury: "0",
    note: "This round was a founder top-up only, bought and sent to the burn address from the founder's wallet. Gloam's fees stay in the treasury.",
  },
];

/** A decimal token amount as base units (18 decimals). */
export function toUnits(amount: string, decimals = 18): bigint {
  const [whole, frac = ""] = amount.split(".");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** Total $GLOAM burned by Gloam buybacks, in base units. */
export function buybackBurnedUnits(entries: readonly BuybackEntry[] = BUYBACKS): bigint {
  return entries.reduce((s, e) => s + toUnits(e.burned), 0n);
}
