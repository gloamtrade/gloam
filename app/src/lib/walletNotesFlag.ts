/**
 * Whether wallet notes are offered (lib/walletNotes): new notes and the Gloam
 * address made from the wallet, so the wallet alone can rebuild the private
 * balance. Off unless NEXT_PUBLIC_WALLET_NOTES is "1", "true", "on" or "yes"
 * (any case). Off, nothing reads or writes wallet-notes state and every note
 * is made as before.
 *
 * No imports, so any page can read it cheaply.
 */
export function walletNotesFrom(raw: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

export function walletNotesOn(): boolean {
  return walletNotesFrom(process.env.NEXT_PUBLIC_WALLET_NOTES);
}
