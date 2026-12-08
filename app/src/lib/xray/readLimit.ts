import { hitRateLimit, type RateResult } from "@/lib/mcpRemote/rateLimit";

/** Every wallet read together, lookups and share cards, each a few RPC calls on the same public node the rest of the server reads from. */
export const XRAY_READS_PER_MIN = 300;
/**
 * Share cards per IP per minute. Crawlers fetch from a few IPs, so this is
 * high; a card past it, or past the shared minute, gets the plain headline.
 */
export const CARDS_PER_IP_PER_MIN = 120;

/** Counts one more wallet read in the shared minute; allowed when it fits. */
export function sharedXrayRead(now = Date.now()): Promise<RateResult> {
  return hitRateLimit("all", "xray-all", XRAY_READS_PER_MIN, now);
}

/** True when the share card for this IP may read a wallet now. */
export async function cardMayRead(ip: string, now = Date.now()): Promise<boolean> {
  if (!(await hitRateLimit(ip, "xray-card", CARDS_PER_IP_PER_MIN, now)).allowed) return false;
  return (await sharedXrayRead(now)).allowed;
}
