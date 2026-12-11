import "server-only";

/**
 * A cash out from Starknet to Solana, against Solana itself (cctpOutSolana
 * says why the recipient is a USDC token account).
 *
 *  - solanaRecipientState: for the form, what a typed Solana address needs: a
 *    wallet (or a program's PDA) Circle can open a USDC account for, never a
 *    token account, a mint or a program; whether it already has one.
 *  - checkSolanaBurn: for the relay, after checkCctpBurn: the burn's
 *    mint_recipient is the USDC account of the owner its hook names, or, when
 *    the hook asks for no account, an existing USDC token account. Anything
 *    else Circle couldn't deliver, so it is never sent. A Solana node that
 *    doesn't answer refuses too (fail closed). What passes comes back as the
 *    account and its owner, the two addresses the relay screens.
 */
import type { Address } from "@solana/kit";
import { heliusRpcUrl } from "@/lib/solanaRings/server";
import { solanaRpc, type SolRpcCall } from "@/lib/solanaRings/partnerAttribution";
import {
  SOLANA_TOKEN_2022_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  SOLANA_USDC_MINT,
  bytes32ToSolana,
  solanaAddress,
  solanaUsdcAta,
  type SolanaRecipientState,
} from "./cctpOutSolana";

/** Solana mainnet: Helius when its key is set, else Solana's public node. */
export function cctpSolanaRpc(): SolRpcCall {
  return solanaRpc(heliusRpcUrl("mainnet") ?? "https://api.mainnet-beta.solana.com");
}

type RpcAccount = { owner: string; executable: boolean; data: unknown } | null;

/** A USDC token account of the classic token program, as getMultipleAccounts (jsonParsed) shows it. */
function isUsdcTokenAccount(a: RpcAccount): boolean {
  if (!a || a.owner !== SOLANA_TOKEN_PROGRAM) return false;
  const info = (a.data as { parsed?: { type?: unknown; info?: { mint?: unknown } } } | null)?.parsed;
  return info?.type === "account" && info.info?.mint === SOLANA_USDC_MINT;
}

/** The wallet that owns a USDC token account (its `owner` field), or null when it isn't one. */
function usdcAccountOwner(a: RpcAccount): Address | null {
  if (!isUsdcTokenAccount(a)) return null;
  const owner = (a!.data as { parsed?: { info?: { owner?: unknown } } }).parsed?.info?.owner;
  return typeof owner === "string" ? solanaAddress(owner) : null;
}

/** Owned by a token program (a token account or a mint), or a program itself: Circle can't open a wallet's USDC account for it. */
function notAWallet(a: RpcAccount): boolean {
  return Boolean(a && (a.executable || a.owner === SOLANA_TOKEN_PROGRAM || a.owner === SOLANA_TOKEN_2022_PROGRAM));
}

async function accounts(rpc: SolRpcCall, keys: string[]): Promise<RpcAccount[] | null> {
  try {
    const r = await rpc<{ value: RpcAccount[] }>("getMultipleAccounts", [keys, { encoding: "jsonParsed", commitment: "confirmed" }]);
    return Array.isArray(r?.value) && r.value.length === keys.length ? r.value : null;
  } catch {
    return null;
  }
}

/** What a Solana address typed as a cash out's recipient needs. */
export async function solanaRecipientState(text: string, rpc: SolRpcCall = cctpSolanaRpc()): Promise<SolanaRecipientState> {
  const owner = solanaAddress(text);
  if (!owner) return { ok: false, code: "bad_address", message: "That isn't a Solana address." };
  const ata = await solanaUsdcAta(owner);
  const got = await accounts(rpc, [owner, ata]);
  if (!got) return { ok: false, code: "unavailable", message: "Solana is slow to answer. Try again." };
  if (notAWallet(got[0]!)) return { ok: false, code: "not_a_wallet", message: "That's a token account or a program, not a wallet. Enter the wallet's own address." };
  return { ok: true, owner, ata, hasAccount: isUsdcTokenAccount(got[1]!) };
}

/** "unavailable", a refusal, or the two addresses the burn pays: the USDC account Circle mints into and its owner. */
export type SolanaBurnCheck = "unavailable" | { refused: string } | { recipient: Address; owner: Address };

/** The relay's check of a burn to Solana (after checkCctpBurn), against Solana. */
export async function checkSolanaBurn(decision: { recipient: string; setupOwner: string | null }, rpc: SolRpcCall = cctpSolanaRpc()): Promise<SolanaBurnCheck> {
  let recipient: Address;
  let owner: Address | null;
  try {
    recipient = bytes32ToSolana(decision.recipient);
    owner = decision.setupOwner ? bytes32ToSolana(decision.setupOwner) : null;
  } catch {
    return { refused: "solana_recipient" };
  }
  if (owner) {
    // Circle opens the owner's USDC account and mints there: the recipient must be exactly that account.
    if ((await solanaUsdcAta(owner)) !== recipient) return { refused: "solana_not_owners_account" };
    const got = await accounts(rpc, [owner]);
    if (!got) return "unavailable";
    return notAWallet(got[0]!) ? { refused: "solana_owner_not_a_wallet" } : { recipient, owner };
  }
  // No account asked for: Circle mints into an existing USDC token account, or can't deliver.
  const got = await accounts(rpc, [recipient]);
  if (!got) return "unavailable";
  const holder = usdcAccountOwner(got[0]!);
  return holder ? { recipient, owner: holder } : { refused: "solana_no_usdc_account" };
}
