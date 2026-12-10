/**
 * A cash out from Starknet to a Solana address (lib/starknetPrivacy/cctpOut
 * says the whole transaction). Shared by the browser and the server.
 *
 * On Solana, Circle mints into a USDC token account, not into a wallet, so a
 * burn to Solana names the recipient wallet's USDC associated token account
 * (ATA) as mint_recipient. The browser derives that account itself from the
 * wallet the person typed, so nothing a server says can point the money
 * anywhere else; the relay derives it again and refuses a burn that differs.
 *
 * When the wallet has no USDC account yet, Circle's Forwarding Service can open
 * it: the burn's hook asks for it (forwardHook with the owner) and Circle's
 * fee for that route covers the rent (includeRecipientSetup=true). Without the
 * account and without the ask, Circle couldn't deliver, so the relay refuses
 * that burn (cctpOutSolanaServer).
 */
import { getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, isAddress, type Address } from "@solana/kit";
import { bytesToHex, hexToBytes } from "./cctp";

/** Circle's USDC on Solana mainnet, the classic token program and the associated token account program: public addresses, not secrets. */
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as Address; // ggignore
export const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address; // ggignore
export const SOLANA_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address; // ggignore
export const SOLANA_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as Address; // ggignore

/** A Solana address as text (base58, 32 bytes), or null. */
export function solanaAddress(text: string): Address | null {
  const t = text.trim();
  return t.length >= 32 && t.length <= 44 && isAddress(t) ? (t as Address) : null;
}

/** A Solana address as 32 bytes in hex (0x + 64), as CCTP writes a recipient. */
export function solanaToBytes32(a: Address): string {
  return bytesToHex(new Uint8Array(getAddressEncoder().encode(a)));
}

/** 32 bytes in hex back to a Solana address. */
export function bytes32ToSolana(hex: string): Address {
  const b = hexToBytes("0x" + hex.replace(/^0x/, "").padStart(64, "0"));
  if (b.length !== 32) throw new Error("Not 32 bytes.");
  return getAddressDecoder().decode(b);
}

/** The USDC associated token account of `owner` (on or off curve), as Circle's docs derive it. */
export async function solanaUsdcAta(owner: Address): Promise<Address> {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: SOLANA_ATA_PROGRAM,
    seeds: [enc.encode(owner), enc.encode(SOLANA_TOKEN_PROGRAM), enc.encode(SOLANA_USDC_MINT)],
  });
  return ata;
}

/** What a Solana recipient needs, from /api/starknet/cctp/solana-recipient. */
export type SolanaRecipientState =
  | { ok: true; owner: string; ata: string; hasAccount: boolean }
  | { ok: false; code: "not_a_wallet" | "bad_address" | "unavailable" | "screened"; message: string };
