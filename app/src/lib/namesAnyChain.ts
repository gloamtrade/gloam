/**
 * Gloam names from any chain. A name lives in the registry on Robinhood Chain
 * and is paid for in $GLOAM there (lib/gloamNames). With this on, someone on
 * another chain asks for a quote in a token they hold there, pays it privately
 * from their balance to the names desk's Gloam address with the quote's id in
 * the payment's private note, and the desk (lib/namesDesk) registers the name
 * for them. A name that has not landed within NAME_LAND_WINDOW_MS of the
 * payment is refunded to the same Gloam address, privately.
 *
 * Off unless NEXT_PUBLIC_NAMES_ANY_CHAIN is 1, true, on or yes (any case), and
 * the server side also needs its secrets (lib/namesDeskServer deskConfig).
 * Shared by the card, the routes and the desk: no server imports here.
 */

const ON = new Set(["1", "true", "on", "yes"]);

/** Whether names from any chain are offered. Read when called, so a test can flip it. */
export function namesAnyChainOn(): boolean {
  return ON.has((process.env.NEXT_PUBLIC_NAMES_ANY_CHAIN ?? "").trim().toLowerCase());
}

/** How long a quote's price holds. */
export const NAME_QUOTE_TTL_MS = 10 * 60_000;
/** A payment that reaches the chain this long after its quote ran out still counts (a slow proof, a busy block). */
export const NAME_PAY_GRACE_MS = 3 * 60_000;
/** From the payment being seen to the name landing; past it the payment is refunded. */
export const NAME_LAND_WINDOW_MS = 15 * 60_000;
/** No new registration is started this close to the end of the window, so a slow one never races its refund. */
export const NAME_LAND_MARGIN_MS = 3 * 60_000;

const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ID_LEN = 24;
const ID_RE = new RegExp(`(?:^|[^A-Za-z0-9_])(nq_[A-Za-z0-9]{${ID_LEN}})(?![A-Za-z0-9_])`);
const ID_EXACT = new RegExp(`^nq_[A-Za-z0-9]{${ID_LEN}}$`);

/** A new quote id: nq_ and 24 random letters and digits (about 143 bits). */
export function newQuoteId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = "";
  // rejection sampling, so every character is equally likely
  while (out.length < ID_LEN) {
    for (const b of random(ID_LEN * 2)) {
      if (b < 248 && out.length < ID_LEN) out += ID_CHARS[b % 62];
    }
  }
  return `nq_${out}`;
}

export function isQuoteId(raw: unknown): raw is string {
  return typeof raw === "string" && ID_EXACT.test(raw);
}

/**
 * The private note a payment for a quote carries: short and plain, within the
 * 80 characters a note holds. It never says Gloam: Pay opens filled in from it,
 * and a note in Gloam's name is what a fake request would copy.
 */
export function nameQuoteNote(name: string, id: string): string {
  return `Name @${name} ${id}`;
}

/** The quote id a payment's private note names, or null. The first one wins. */
export function quoteIdInNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const m = ID_RE.exec(note);
  return m ? m[1]! : null;
}

/** Where a quote is, as the card and the API show it. */
export type NameQuoteState =
  /** waiting for the payment */
  | "open"
  /** the payment arrived; the desk is securing it and registering the name */
  | "paid"
  | "registered"
  /** the name could not land in time, or the payment did not match: the payment goes back */
  | "refunding"
  | "refunded"
  /** the quote ran out with no payment */
  | "expired"
  /** the payment was taken back by its sender before the desk could secure it */
  | "taken_back"
  /** a payment the desk could not settle by itself: Gloam looks at it by hand */
  | "held";

export type NameQuoteView = {
  id: string;
  name: string;
  years: number;
  chainId: number;
  /** Token address on that chain (0x000…0 for the chain's own coin). */
  asset: string;
  symbol: string;
  decimals: number;
  /** What to pay in all, in the token's smallest unit, partner fee included. */
  amountWei: string;
  /** The partner's share of amountWei, or "0". */
  feeWei: string;
  /** The names desk's Gloam address: pay it privately. */
  payTo: string;
  /** The private note the payment must carry. */
  note: string;
  /** Pay before this (ms). */
  expiresAt: number;
  state: NameQuoteState;
  /** When the name landed (ms), once it has. */
  registeredAt?: number | null;
};

/** One short line for each state, for the card. */
export function nameQuoteStateText(state: NameQuoteState, name: string): string {
  switch (state) {
    case "open":
      return "Waiting for your payment.";
    case "paid":
      return `Payment received. Registering @${name} on Robinhood Chain.`;
    case "registered":
      return `@${name} is yours.`;
    case "refunding":
      return `@${name} could not be registered. Your payment is on its way back to your private balance.`;
    case "refunded":
      return "Your payment is back in your private balance.";
    case "expired":
      return "This quote ran out. Get a new one to try again.";
    case "taken_back":
      return "The payment was taken back before it could be used, so nothing was registered.";
    case "held":
      return "This payment needs a look from Gloam. Nothing is lost: write to Gloam with the quote id.";
  }
}

/** Ends here: nothing more happens to the quote. */
export function nameQuoteDone(state: NameQuoteState): boolean {
  return state === "registered" || state === "refunded" || state === "expired" || state === "taken_back" || state === "held";
}
