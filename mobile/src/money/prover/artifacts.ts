import { GLOAM_ORIGIN } from '../config';

/**
 * The mainnet circuit files, the same ones gloam.trade proves with
 * (app/src/lib/circuitArtifacts.ts): the shared .wasm files and the trusted
 * setup's final keys (ceremony-final). Fetched from gloam.trade when first
 * needed and checked against these SHA-256 fingerprints before use, so a
 * changed file can never make a proof.
 */
export type CircuitName = 'unshield' | 'transfer' | 'shield' | 'receipt' | 'funds';

type File = { url: string; sha256: string };

export const CIRCUITS: Record<CircuitName, { wasm: File; zkey: File }> = {
  unshield: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/unshield.wasm`, sha256: '84ac0942b1618c6112a10bfe82ff0a62a80b7a14881565781eb513e9e581c480' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/unshield_final.zkey`, sha256: '5a12073f3f84b52f794feaf862fb1d48301124319db95a9c6d0dc58277fa54ed' },
  },
  transfer: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/transfer.wasm`, sha256: '081929509c3477ee264cb2422183018c23122d59952ed4a61c4932c95d360872' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/transfer_final.zkey`, sha256: 'bdbae966705bc85e76571b4945da74a43fc4503a955fd4e3799358bcff749cdb' },
  },
  // The proof of payment circuit (web lib/proofs/artifacts: the shared .wasm, the ceremony's final key).
  receipt: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/receipt.wasm`, sha256: '14733e0d4f598d6b392ce8e955eae5624ace80932aa9acdb9298d26c6d1a8fc1' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/receipt_final.zkey`, sha256: 'b6b2352ecb393c7f0709177f89168d9d4fef53282fb24a98c1c08d9adb7cdd86' },
  },
  // The proof of funds circuit (web lib/proofs/artifacts: the shared .wasm, the ceremony's final key).
  funds: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/funds.wasm`, sha256: '92107909cf3beed082adfadc26195c450e071a8350632f38ef9f8aca40cac1eb' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/funds_final.zkey`, sha256: 'e3fadcf8ce4aeaf07a6a96c2b74b6774ae0a8ba3c1aa4496a033c69f81b54228' },
  },
  shield: {
    wasm: { url: `${GLOAM_ORIGIN}/circuits/shield.wasm`, sha256: '58157ec90f8af891acfa998bd599511b4d5cd06803cea32ab28a6eea8a9b2336' },
    zkey: { url: `${GLOAM_ORIGIN}/circuits/final/shield_final.zkey`, sha256: '3054877c35e2e0e9f76c43aa4791ac2b3ac51b8967d51be2215e89c0a5fbb512' },
  },
};
