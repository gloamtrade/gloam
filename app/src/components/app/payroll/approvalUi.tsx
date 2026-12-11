"use client";

import { formatUnits, zeroAddress, type Address } from "viem";
import { getNetwork, NETWORK_KEYS, networkName } from "@/lib/networks";
import { knownTokens, nativeTokenFor } from "@/lib/tokens";

/** What an approval is, said once wherever approvals are set up or shown. */
export const APPROVAL_NOTE =
  "The Gloam app on this device checks the approval before anything is proven or sent. It is not an on-chain multisig: your keys can still move your private balance outside the app.";

type ApprovalIconName = "check" | "clock" | "alert" | "link" | "x" | "people";

export function ApprovalIcon({ name, className = "h-4 w-4" }: { name: ApprovalIconName; className?: string }) {
  const common = {
    className,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "check":
      return (
        <svg {...common}>
          <path d="M5 12.5l4.2 4.2L19 7" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.75v5M12 16.25v.01" />
        </svg>
      );
    case "link":
      return (
        <svg {...common}>
          <path d="M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1" />
          <path d="M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1" />
        </svg>
      );
    case "x":
      return (
        <svg {...common}>
          <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
        </svg>
      );
    case "people":
      return (
        <svg {...common}>
          <circle cx="9" cy="8.25" r="3.25" />
          <path d="M3.5 19.25c.6-3 2.8-4.75 5.5-4.75s4.9 1.75 5.5 4.75" />
          <path d="M15.5 5.5a3.25 3.25 0 010 5.5M17.5 14.75c1.5.6 2.6 2.2 3 4.5" />
        </svg>
      );
  }
}

/** "Dec 14, 10:30 AM". */
export function whenLabel(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The network a run names, by chain id, or null for one this app doesn't know. */
export function runNetworkLabel(chainId: number): string | null {
  const net = NETWORK_KEYS.map(getNetwork).find((n) => n.chainId === chainId);
  return net ? networkName(net) : null;
}

/** The asset a run names on its own chain: symbol, decimals, logo. Read by chain, never from the network the page shows. */
export function runAsset(chainId: number, asset: Address): { symbol: string; decimals: number; logoId: string; known: boolean } {
  if (asset.toLowerCase() === zeroAddress) {
    const t = nativeTokenFor(chainId);
    return { symbol: t.symbol, decimals: t.decimals, logoId: t.id, known: true };
  }
  const t = knownTokens(chainId).find((x) => x.address.toLowerCase() === asset.toLowerCase());
  return t
    ? { symbol: t.symbol, decimals: t.decimals, logoId: t.id, known: true }
    : { symbol: `${asset.slice(0, 6)}…${asset.slice(-4)}`, decimals: 18, logoId: "", known: false };
}

/** Every unit of a raw amount, grouped ("1,250.5"): what an approver signs for is never rounded. */
export function exactAmount(raw: string | bigint, decimals: number): string {
  const [whole, frac = ""] = formatUnits(BigInt(raw), decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

export function peopleLabel(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"}`;
}
