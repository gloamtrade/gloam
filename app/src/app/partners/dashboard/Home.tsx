"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ELYSIUM } from "@/lib/elysium";
import { BNB } from "@/lib/bnb";
import { ARC } from "@/lib/arc";
import type { Stats } from "./client";
import { fmtInt, fmtUsd, shortAddr } from "./ui";

function Check({ done }: { done: boolean }) {
  return done ? (
    <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-sealed-soft text-sealed">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
        <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  ) : (
    <span aria-hidden className="h-6 w-6 shrink-0 rounded-full border border-dashed border-line-strong" />
  );
}

/** Until the first payment is counted: what is done, and the one thing to do next. */
function GettingStarted({ steps }: { steps: { label: string; done: boolean; action: string; go: () => void }[] }) {
  const next = steps.findIndex((x) => !x.done);
  if (next === -1) return null;
  return (
    <section aria-labelledby="getting-started" className="gl-card overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-5 sm:px-6">
        <h2 id="getting-started" className="text-[15px] font-medium text-foreground">
          Get started
        </h2>
        <p className="tnum text-[12.5px] text-mute">
          {steps.filter((x) => x.done).length} of {steps.length} done
        </p>
      </div>
      <ol className="mt-3 divide-y divide-line border-t border-line">
        {steps.map((x, i) => (
          <li key={x.label} className="flex min-h-[60px] items-center gap-3 px-5 py-2.5 sm:px-6">
            <Check done={x.done} />
            <span className={`min-w-0 flex-1 text-[14.5px] ${x.done ? "text-mute line-through decoration-line-strong" : "text-foreground"}`}>{x.label}</span>
            {i === next && (
              <button type="button" onClick={x.go} className="btn btn-ink btn-sm shrink-0">
                {x.action}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function StatCard({ label, value, sub, icon, loading }: { label: string; value: string; sub: ReactNode; icon: ReactNode; loading?: boolean }) {
  return (
    <div className="gl-card flex min-w-0 flex-col px-4 py-4 sm:px-5 sm:py-5">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 truncate text-[13.5px] text-soft">{label}</p>
        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line text-mute max-sm:hidden">
          {icon}
        </span>
      </div>
      {loading ? (
        <div className="mt-2 h-8 w-16 rounded-lg bg-surface motion-safe:animate-pulse" />
      ) : (
        <p title={value} className="tnum mt-3 truncate text-[26px] font-light leading-none tracking-[-0.025em] text-foreground sm:mt-1 sm:text-[30px]">
          {value}
        </p>
      )}
      <p className="mt-auto pt-4 text-[12.5px] leading-snug text-mute">{sub}</p>
    </div>
  );
}

const ico = (d: string) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

type ToolTab = "sdk" | "http" | "proofs" | "mcp";

const TOOL_TABS: [ToolTab, string][] = [
  ["sdk", "SDK"],
  ["http", "HTTP"],
  ["proofs", "Proofs"],
  ["mcp", "MCP"],
];

/** The quickstart, as one block: what a key does, and the code for it. */
function Toolkit({ origin, liveKeys, hasKey, onKeys }: { origin: string; liveKeys: boolean; hasKey: boolean; onKeys: () => void }) {
  const [tab, setTab] = useState<ToolTab>("sdk");
  const base = origin || "https://gloam.trade";
  // Mainnet first: a test key (all there is before a mainnet opens) uses Robinhood Chain testnet instead.
  const chainId = liveKeys ? 4663 : 46630;
  const others = [4217, 8453, 1, ...(ELYSIUM ? [ELYSIUM.chainId] : []), ...(BNB ? [BNB.chainId] : []), ...(ARC ? [ARC.chainId] : [])]
    .join(", ")
    .replace(/, (\d+)$/, " or $1");
  const code: Record<ToolTab, { code: string; lang: "ts" | "bash" | "json"; title: string; meta?: string }> = {
    sdk: {
      title: "server.ts",
      meta: "@gloamtrade/sdk",
      lang: "ts",
      code: `import { GloamApiClient } from "@gloamtrade/sdk";

// GLOAM_API_KEY lives on your server, never in a browser bundle.
const gloam = new GloamApiClient({ apiKey: process.env.GLOAM_API_KEY!${base === "https://gloam.trade" ? "" : `, baseUrl: "${base}"`} });

// A private payment your user proved (buildPrivateSendIntent or buildGloamPayment).
const { hash, attribution } = await gloam.relay(sendIntent);

// A cash out (buildUnshieldIntent): the amount is public, so your fee is a share of it.
await gloam.relay(cashOutIntent);

// A deposit your app helped make, from the user's own wallet (within 24 hours).
await gloam.attributeDeposit({ chainId: ${chainId}, txHash: depositHash });`,
    },
    http: {
      title: "Terminal",
      lang: "bash",
      code: `# Check the key: answers with your app name and fee setting
curl ${base}/api/v1/me \\
  -H "Authorization: Bearer $GLOAM_API_KEY"

# Relay a private payment your user proved
curl ${base}/api/v1/relay \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "chainId": ${chainId}, "action": "transfer",
        "proof": "0x…", "root": "0x…", "nullifier": "0x…",
        "commitments": ["0x…", "0x…"] }'`,
    },
    proofs: {
      title: "Check a proof of funds, payment or payroll",
      lang: "bash",
      code: `curl ${base}/api/v1/proofs/verify \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "proof": "gloamfunds1:…" }'`,
    },
    mcp: {
      title: "MCP client config",
      meta: "@gloamtrade/mcp",
      lang: "json",
      code: `{
  "mcpServers": {
    "gloam": { "command": "npx", "args": ["-y", "@gloamtrade/mcp"] }
  }
}`,
    },
  };
  const c = code[tab];
  const note: Record<ToolTab, ReactNode> = {
    sdk: "Your users prove each payment in their own browser or agent with the SDK. Your server relays it with your key, and it counts to you.",
    http: liveKeys
      ? `These examples use Robinhood Chain (4663) and a gloam_live_ key. On another mainnet, use its chain id (${others}). A gloam_test_ key works on the testnets.`
      : "These examples use Robinhood Chain testnet (46630) and a test key.",
    proofs: "Check a proof of funds, a payment or a payroll total that someone shared with you. Vault status, the leaf list and payment request links are in the API reference.",
    mcp: "For agents: private payments with spending limits set by the owner. With no settings it reads and plans, and never signs.",
  };

  return (
    <section aria-labelledby="toolkit" className="grid grid-cols-1 gap-6 pt-4 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-10">
      <div className="min-w-0">
        <p className="t-eyebrow">Developer toolkit</p>
        <h2 id="toolkit" className="mt-1.5 text-[22px] font-light leading-tight tracking-[-0.01em] text-foreground">
          Relay private payments from your app
        </h2>
        <p className="mt-3 max-w-[48ch] text-[14px] leading-relaxed text-mute">
          One key on your server. Payments your users prove and you relay count to you, and your fee arrives in your Gloam app.
        </p>
        <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-[13.5px]">
          <Link href="/docs/partners" className="gl-arrowlink">
            API reference
          </Link>
          <Link href="/sdk" className="gl-arrowlink">
            SDK
          </Link>
          <Link href="/docs/agents" className="gl-arrowlink">
            MCP server
          </Link>
        </div>
        <p className="mt-6 rounded-xl bg-surface px-4 py-3 text-[13px] leading-relaxed text-soft">{note[tab]}</p>
        {!hasKey && (
          <button type="button" onClick={onKeys} className="btn btn-ghost btn-sm mt-4">
            Create your first key
          </button>
        )}
      </div>
      <div className="min-w-0">
        <div role="tablist" aria-label="Examples" className="mb-3 flex gap-1 overflow-x-auto">
          {TOOL_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-9 shrink-0 rounded-full px-3.5 text-[13px] transition-colors ${
                tab === id ? "bg-foreground text-background" : "text-mute hover:bg-surface hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <CodeBlock key={tab} code={c.code} lang={c.lang} title={c.title} meta={c.meta} />
      </div>
    </section>
  );
}

export function Home({
  name,
  wallet,
  stats,
  statsLoading,
  activeKeys,
  maxKeys,
  keysLoaded,
  liveKeys,
  feesSet,
  origin,
  onReports,
  onKeys,
  onPayouts,
}: {
  name: string;
  wallet: string;
  /** Mainnet figures. */
  stats: Stats | null;
  statsLoading: boolean;
  activeKeys: number;
  maxKeys: number;
  keysLoaded: boolean;
  liveKeys: boolean;
  /** The fee setting was saved at least once (or is above zero). */
  feesSet: boolean;
  origin: string;
  onReports: () => void;
  onKeys: () => void;
  onPayouts: () => void;
}) {
  const t = stats?.totals;
  const counted = Boolean(stats && (t!.privatePayments + t!.cashOuts + t!.deposits + t!.privateSwaps > 0 || stats.recent.length > 0));
  const loading = statsLoading && !stats;
  return (
    <div className="space-y-6">
      <div className="gl-pagehead gap-4 border-b border-line pb-6">
        <div className="min-w-0">
          <h1 className="t-display-m text-foreground">Welcome back, {name}</h1>
          <p className="mt-2 text-[15px] leading-relaxed text-mute">Your keys, your links, and what they brought in.</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button type="button" onClick={onReports} className="btn btn-ghost btn-sm">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M4 19.5h16M7 16v-4m5 4V8m5 8v-6" />
            </svg>
            View reports
          </button>
          <button type="button" onClick={onKeys} className="btn btn-ink btn-sm">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
            Create API key
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          label="API keys"
          value={keysLoaded ? fmtInt(activeKeys) : "0"}
          loading={!keysLoaded}
          icon={ico("M10.5 13.5a4 4 0 1 1-1-4.9l7-7m-2.5 2.5l2 2m-4.5.5l2 2")}
          sub={`Active, of ${maxKeys} at most.`}
        />
        <StatCard
          label="Private payments"
          value={fmtInt(t?.privatePayments ?? 0)}
          loading={loading}
          icon={ico("M6.5 11V8a5.5 5.5 0 0 1 11 0v3M5 11h14v9.5H5z")}
          sub="Mainnet, counted per day once the day (UTC) ends."
        />
        <StatCard
          label="Fees earned"
          value={fmtUsd(stats?.feesCharged?.usd ?? 0)}
          loading={loading}
          icon={ico("M4 16.5l5-5 3.5 3.5 7.5-7.5M15 7.5h5v5")}
          sub={`Mainnet, ${fmtInt(stats?.feesCharged?.count ?? 0)} ${stats?.feesCharged?.count === 1 ? "fee" : "fees"} landed in your Gloam app.`}
        />
        <StatCard
          label="Members"
          value="1"
          icon={ico("M8.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.4 3-5.5 6-5.5s5.4 2.1 6 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M17.5 14.7c2 .6 3.4 2.5 3.9 5.3")}
          sub={<span className="tnum">The wallet that owns this account, {shortAddr(wallet)}.</span>}
        />
      </div>

      {keysLoaded && (
        <GettingStarted
          steps={[
            { label: "Create an API key", done: activeKeys > 0, action: "Create a key", go: onKeys },
            { label: "Set your fee and where it arrives", done: feesSet, action: "Set fees", go: onPayouts },
            { label: "Relay your first payment", done: counted, action: "See how", go: () => document.getElementById("toolkit")?.scrollIntoView({ behavior: "smooth", block: "start" }) },
          ]}
        />
      )}

      <Toolkit origin={origin} liveKeys={liveKeys} hasKey={activeKeys > 0} onKeys={onKeys} />
    </div>
  );
}
