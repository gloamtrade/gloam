"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ELYSIUM } from "@/lib/elysium";
import { BNB } from "@/lib/bnb";
import { ARC } from "@/lib/arc";
import { PartnerMark, siteLabel, xProfileUrl } from "@/components/partners/PartnerMark";
import { feeChainsSet, partnerFeeChains } from "@/lib/partnerNetworks";
import type { LinkCodeView, PartnerAccount, Stats } from "./client";
import { ActivityList } from "./Reports";
import { ago, Card, CopyButton, fmtInt, fmtUsd, shortAddr } from "./ui";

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

type Step = {
  id: string;
  label: string;
  done: boolean;
  /** Nice to have: the list never points at it while a needed step is open. */
  optional?: boolean;
  /** What is set now, one quiet line. */
  status?: ReactNode;
  /** Shown under the step while it is the next one: what to do, and its code. */
  detail?: ReactNode;
  action: string;
  go: () => void;
};

/** Every setup step, what is done, and the next one opened with its snippet. */
function Setup({ steps }: { steps: Step[] }) {
  const open = steps.find((x) => !x.done && !x.optional) ?? steps.find((x) => !x.done) ?? null;
  const doneCount = steps.filter((x) => x.done).length;
  return (
    <section aria-labelledby="setup" className="gl-card overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-5 sm:px-6">
        <h2 id="setup" className="text-[15px] font-medium text-foreground">
          {open ? "Get set up" : "Setup"}
        </h2>
        <p className="tnum text-[12.5px] text-mute">
          {doneCount} of {steps.length} done
        </p>
      </div>
      <ol className="mt-3 divide-y divide-line border-t border-line">
        {steps.map((x) => {
          const isNext = open?.id === x.id;
          return (
            <li key={x.id} className="px-5 py-3 sm:px-6">
              <div className="flex min-h-[40px] items-center gap-3">
                <Check done={x.done} />
                <span className="min-w-0 flex-1">
                  <span className={`block text-[14.5px] ${x.done ? "text-soft" : "text-foreground"}`}>
                    {x.label}
                    {x.optional && !x.done && <span className="ml-2 text-[12px] text-mute">Optional</span>}
                  </span>
                  {x.status && <span className="mt-0.5 block text-[12.5px] leading-snug text-mute">{x.status}</span>}
                </span>
                {!x.done && (
                  <button type="button" onClick={x.go} className={`btn btn-sm shrink-0 ${isNext ? "btn-ink" : "btn-quiet"}`}>
                    {x.action}
                  </button>
                )}
              </div>
              {isNext && x.detail && <div className="mt-3 min-w-0 sm:pl-9">{x.detail}</div>}
            </li>
          );
        })}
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

const usd2 = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const pct2 = (bps: number) => `${(bps / 100).toFixed(2)}%`;

const FEE_CHAINS = partnerFeeChains();

/** Every fee chain, set or not: "Robinhood Chain" with a check, "Tempo" without. */
function FeeChains({ feeTo }: { feeTo: PartnerAccount["feeTo"] }) {
  const set = new Set(feeChainsSet(feeTo, FEE_CHAINS));
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {FEE_CHAINS.map((c) => {
        const on = set.has(c.label);
        return (
          <span
            key={c.key}
            className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] ${on ? "bg-sealed-soft text-sealed" : "border border-dashed border-line-strong text-mute"}`}
            title={on ? `Fees arrive on ${c.label}` : `No address on ${c.label}: no fee is added there`}
          >
            {on && (
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            {c.label}
          </span>
        );
      })}
    </span>
  );
}

export function Home({
  partner,
  wallet,
  stats,
  statsLoading,
  activeKeys,
  maxKeys,
  keysLoaded,
  liveKeys,
  codes,
  origin,
  onReports,
  onKeys,
  onPayouts,
  onProfile,
  onLinks,
}: {
  partner: PartnerAccount;
  wallet: string;
  /** Mainnet figures. */
  stats: Stats | null;
  statsLoading: boolean;
  activeKeys: number;
  maxKeys: number;
  keysLoaded: boolean;
  liveKeys: boolean;
  /** The account's link codes, null while loading. */
  codes: LinkCodeView[] | null;
  origin: string;
  onReports: () => void;
  onKeys: () => void;
  onPayouts: () => void;
  onProfile: () => void;
  onLinks: () => void;
}) {
  const t = stats?.totals;
  const counted = Boolean(stats && (t!.privatePayments + t!.cashOuts + t!.deposits + t!.privateSwaps > 0 || stats.recent.length > 0));
  const loading = statsLoading && !stats;
  const base = origin || "https://gloam.trade";
  const f = partner.fees;
  const anyFee = f.privatePaymentCents + f.cashoutBps + f.depositBps > 0;
  const feeChains = feeChainsSet(partner.feeTo, FEE_CHAINS);
  const live = (codes ?? []).filter((c) => c.state === "live");
  const chainId = liveKeys ? 4663 : 46630;
  const toToolkit = () => document.getElementById("toolkit")?.scrollIntoView({ behavior: "smooth", block: "start" });

  const steps: Step[] = [
    {
      id: "profile",
      label: "Add your site and X",
      done: Boolean(partner.website || partner.x),
      status:
        partner.website || partner.x
          ? [partner.website ? siteLabel(partner.website) : null, partner.x ? `@${partner.x}` : null].filter(Boolean).join(" · ")
          : "Your logo comes from them.",
      detail: <p className="text-[13.5px] leading-relaxed text-mute">Your logo is taken from your X profile, or your site. You can upload one instead.</p>,
      action: "Add them",
      go: onProfile,
    },
    {
      id: "key",
      label: "Create an API key",
      done: activeKeys > 0,
      status: `${fmtInt(activeKeys)} active, of ${fmtInt(maxKeys)} at most.`,
      detail: <CodeBlock title="Check your key" lang="bash" code={`curl ${base}/api/v1/me \\\n  -H "Authorization: Bearer $GLOAM_API_KEY"`} />,
      action: "Create a key",
      go: onKeys,
    },
    {
      id: "fee",
      label: "Set your fee",
      optional: true,
      done: anyFee,
      status: `${usd2(f.privatePaymentCents)} per private payment · ${pct2(f.cashoutBps)} per cash out · ${pct2(f.depositBps)} per deposit`,
      detail: <p className="text-[13.5px] leading-relaxed text-mute">Your users pay it on top, as one private payment to you. Zero is fine.</p>,
      action: "Set your fee",
      go: onPayouts,
    },
    {
      id: "fee-to",
      label: "Add where fees arrive",
      optional: !anyFee,
      done: feeChains.length > 0,
      status: <FeeChains feeTo={partner.feeTo} />,
      detail: (
        <p className="text-[13.5px] leading-relaxed text-mute">
          Your Gloam address on each chain, from Receive in the Gloam app. No address on a chain: no fee is added there.
        </p>
      ),
      action: "Add addresses",
      go: onPayouts,
    },
    {
      id: "link",
      label: "Make a link code",
      optional: true,
      done: live.length > 0,
      status: codes === null ? undefined : live.length > 0 ? `${fmtInt(live.length)} live.` : "For pay and swap links that count to you.",
      detail: (
        <CodeBlock
          title="A pay link with your code"
          lang="bash"
          code={`${base}/app/vault?tab=move&mode=pay#to=<address>&amount=25&asset=USDG&chain=robinhood-mainnet&p=<your code>`}
        />
      ),
      action: "Make a code",
      go: onLinks,
    },
    {
      id: "first",
      label: "First payment counted",
      done: counted,
      status: counted && stats?.lastActivity ? `Latest public activity ${ago(stats.lastActivity)}.` : "Mainnet. Private payments show once their day (UTC) ends.",
      detail: (
        <CodeBlock
          title="server.ts"
          meta="@gloamtrade/sdk"
          lang="ts"
          code={`const gloam = new GloamApiClient({ apiKey: process.env.GLOAM_API_KEY! });\nawait gloam.relay(sendIntent); // counts to you\nawait gloam.attributeDeposit({ chainId: ${chainId}, txHash });`}
        />
      ),
      action: "See how",
      go: toToolkit,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="gl-pagehead gap-4 border-b border-line pb-6">
        <div className="flex min-w-0 items-center gap-4">
          <PartnerMark name={partner.name} src={partner.logo?.url} size={52} />
          <div className="min-w-0">
            <h1 className="t-display-m truncate text-foreground">Welcome back, {partner.name}</h1>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-mute">
              {partner.website && (
                <a href={partner.website} target="_blank" rel="noreferrer" className="gl-arrowlink">
                  {siteLabel(partner.website)}
                </a>
              )}
              {partner.x && (
                <a href={xProfileUrl(partner.x)} target="_blank" rel="noreferrer" className="gl-arrowlink">
                  @{partner.x}
                </a>
              )}
              {!partner.website && !partner.x && (
                <button type="button" onClick={onProfile} className="underline decoration-line-strong underline-offset-4 hover:text-foreground">
                  Add your site and X
                </button>
              )}
            </p>
          </div>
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
          label="Private payments"
          value={fmtInt(t?.privatePayments ?? 0)}
          loading={loading}
          icon={ico("M6.5 11V8a5.5 5.5 0 0 1 11 0v3M5 11h14v9.5H5z")}
          sub="Mainnet, counted per day once the day (UTC) ends."
        />
        <StatCard
          label="Volume"
          value={fmtUsd((t?.publicVolumeUsd ?? 0) + (t?.swapVolumeUsd ?? 0))}
          loading={loading}
          icon={ico("M12 3.5v17M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.4 4.5 3.3-2 3.2-4.5 3.2-4.5-1.4-4.5-3.2")}
          sub={`Mainnet cash outs, deposits and swap inputs${t?.unpriced ? `. ${fmtInt(t.unpriced)} not priced` : ""}.`}
        />
        <StatCard
          label="Fees earned"
          value={fmtUsd(stats?.feesCharged?.usd ?? 0)}
          loading={loading}
          icon={ico("M4 16.5l5-5 3.5 3.5 7.5-7.5M15 7.5h5v5")}
          sub={`Mainnet, ${fmtInt(stats?.feesCharged?.count ?? 0)} ${stats?.feesCharged?.count === 1 ? "fee" : "fees"} landed in your Gloam app.`}
        />
        <StatCard
          label="API keys"
          value={keysLoaded ? fmtInt(activeKeys) : "0"}
          loading={!keysLoaded}
          icon={ico("M10.5 13.5a4 4 0 1 1-1-4.9l7-7m-2.5 2.5l2 2m-4.5.5l2 2")}
          sub={<span className="tnum">Active, of {fmtInt(maxKeys)}. Owned by {shortAddr(wallet)}.</span>}
        />
      </div>

      {keysLoaded && <Setup steps={steps} />}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card
          title="Latest activity"
          flush
          action={
            <button type="button" onClick={onReports} className="gl-arrowlink text-[13px]">
              All in Reports
            </button>
          }
          foot="Mainnet cash outs, deposits and swaps, as the chain shows them. Private payments are counted, never listed."
        >
          {loading ? (
            <div className="h-[204px] motion-safe:animate-pulse" aria-busy="true" />
          ) : (stats?.recent.length ?? 0) === 0 ? (
            <p className="px-5 py-10 text-center text-[13.5px] text-mute sm:px-6">Nothing public yet. It shows here once it lands.</p>
          ) : (
            <ActivityList items={stats!.recent.slice(0, 5)} />
          )}
        </Card>
        <Card
          title="Link codes"
          flush
          action={
            <button type="button" onClick={onLinks} className="gl-arrowlink text-[13px]">
              Manage
            </button>
          }
        >
          {codes === null ? (
            <div className="h-[160px] motion-safe:animate-pulse" aria-busy="true" />
          ) : live.length === 0 ? (
            <div className="px-5 py-10 text-center sm:px-6">
              <p className="text-[13.5px] text-mute">No live codes.</p>
              <button type="button" onClick={onLinks} className="btn btn-ghost btn-sm mt-3">
                Make a code
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {live.slice(0, 4).map((c) => (
                <li key={c.code} className="flex min-h-[56px] items-center gap-3 px-5 py-2 sm:px-6">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] text-foreground">{c.label || "Link code"}</span>
                    <span className="tnum block truncate text-[12.5px] text-mute">p={c.code}</span>
                  </span>
                  <CopyButton text={c.code} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Toolkit origin={origin} liveKeys={liveKeys} hasKey={activeKeys > 0} onKeys={onKeys} />
    </div>
  );
}
