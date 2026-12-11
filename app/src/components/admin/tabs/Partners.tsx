"use client";

/**
 * The partner program, top to bottom: four figures, one table with every
 * partner and the program's total, the chosen partner's facts and actions
 * (name in links, messages, remove) over their breakdown, codes and addresses,
 * then the on-chain match.
 */
import { useEffect, useState, type ReactNode } from "react";
import { HowItWorks } from "@/components/ui/HowItWorks";
import { PartnerMark, siteLabel, xProfileUrl } from "@/components/partners/PartnerMark";
import { BusyLabel } from "@/components/ui/Spinner";
import { shortAddress } from "@/lib/chain";
import { feeChainsSet } from "@/lib/partnerNetworks";
import { AdminBackfill, AdminPartnerDetail } from "../AdminPartnerDetail";
import { useAdminResource, type Env } from "../data";
import { fmtUsd, fmtUsdBig, n } from "../format";
import { BigFigures, CsvLink, DataTable, LoadError, Note, Notice, Panel, PanelSkeleton } from "../ui";

export type AdminPartner = {
  id: string;
  owner: string;
  name: string;
  website: string | null;
  /** The partner's X handle, without the @. */
  x?: string | null;
  /** Its logo from Gloam's own route, and where it came from; null: initials. */
  logo?: { source: "x" | "site" | "upload"; version: string; url: string } | null;
  /** Hidden from this list's default view and the program's totals (a test account). */
  hidden?: boolean;
  fees: { privatePaymentCents: number; cashoutBps: number; depositBps: number };
  relayApproved: boolean;
  /** The name approved to show in links, or null. */
  approvedName?: string | null;
  nameAwaitingApproval?: boolean;
  createdAt: number;
  activeKeys: number;
  /** Live link codes. */
  liveCodes?: number;
  /** Receiving addresses for the on-chain match: all, and proven by signature. */
  addresses?: { total: number; verified: number };
  /** "partial:<n>" when older activity outran what could be split into mainnet and testnet. */
  migration?: string | null;
  /** Interface fees charged (lib/partnerFees), as reported with each fee's own private payment. */
  feesCharged?: { count: number; usd: number } | null;
  /** Where the partner's fees arrive, by chain or network (Gloam addresses). */
  feeTo?: Record<string, string>;
  totals: {
    privatePayments: number;
    cashOuts: number;
    deposits: number;
    privateSwaps?: number;
    publicVolumeUsd: number;
    swapVolumeUsd?: number;
    commissionUsd: number;
    vaultFeeUsd?: number;
    unpriced: number;
    lastActivity: number | null;
    bySource?: Record<"api" | "link" | "chain", { counts: Record<string, number>; volumeUsd: number; vaultFeeUsd: number }>;
  } | null;
};

export type PartnersPayload = {
  backend: "redis" | "memory" | "none";
  partners: AdminPartner[];
  totals: {
    privatePayments: number;
    cashOuts: number;
    deposits: number;
    privateSwaps?: number;
    publicVolumeUsd: number;
    swapVolumeUsd?: number;
    commissionUsd: number;
    vaultFeeUsd?: number;
  } | null;
};

/** How many a source brought in, every kind. */
export function sourceCount(t: AdminPartner["totals"], s: "api" | "link" | "chain"): number {
  const c = t?.bySource?.[s]?.counts;
  return c ? Object.values(c).reduce((a, b) => a + b, 0) : 0;
}

/** Everything a partner brought in, every kind, counted. */
export function partnerActivity(t: AdminPartner["totals"]): number {
  return t ? t.privatePayments + t.cashOuts + t.deposits + (t.privateSwaps ?? 0) : 0;
}

export const partnersUrl = (tier: Env) => `/api/partners/admin?tier=${tier}`;

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;

/** A small pill button for a partner's actions. */
const chip = "inline-flex h-8 items-center rounded-full border px-3 text-[12.5px] transition-colors disabled:opacity-50";

/** What is approved, waiting or hidden, said in words after the name. */
function statusWords(p: AdminPartner): string[] {
  return [
    p.hidden ? "Hidden" : "",
    p.nameAwaitingApproval ? "Name waiting" : p.approvedName ? "Name shown" : "",
    p.relayApproved ? "Messages approved" : "",
  ].filter(Boolean);
}

const LOGO_WORDS: Record<"x" | "site" | "upload", string> = { x: "From their X profile", site: "From their website", upload: "Uploaded by them" };

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="min-w-0 border-t border-line py-3">
      <dt className="text-[12.5px] text-mute">{k}</dt>
      <dd className="tnum mt-1 text-[14px] leading-snug text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function PartnersTab({ tier }: { tier: Env }) {
  const res = useAdminResource<PartnersPayload>(partnersUrl(tier), "Partners");
  const [saving, setSaving] = useState<string | null>(null);
  /** Which button of that partner is saving, for its spinner. */
  const [savingWhat, setSavingWhat] = useState<"relay" | "name" | "remove" | "hidden" | "logo" | null>(null);
  /** Hidden accounts (test accounts) show in the table only when asked. */
  const [showHidden, setShowHidden] = useState(false);
  const [logoNote, setLogoNote] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The account whose Remove was clicked once: a second click removes it. */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [removedNote, setRemovedNote] = useState<string | null>(null);

  // a partner picked in the table opens under it: bring its panel into view
  useEffect(() => {
    if (!open) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("partner")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [open]);

  /** Removes an account for good (lib/partnerRemove), after the inline confirm. */
  const remove = async (p: AdminPartner) => {
    setSaving(p.id);
    setSavingWhat("remove");
    setSaveErr(null);
    setRemovedNote(null);
    try {
      const r = await fetch("/api/partners/admin", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: p.id, remove: true }),
      });
      const json = (await r.json().catch(() => null)) as {
        ok?: boolean;
        data?: { removed?: { keysRevoked?: number; codesRevoked?: number; addressesDropped?: number } };
        error?: { message?: string };
      } | null;
      if (!r.ok || !json?.ok) {
        setSaveErr(json?.error?.message ?? `Removing failed (${r.status})`);
        return;
      }
      const x = json.data?.removed ?? {};
      setRemovedNote(
        `Removed ${p.name}: ${n(x.keysRevoked ?? 0)} keys revoked, ${n(x.codesRevoked ?? 0)} link codes revoked, ${n(x.addressesDropped ?? 0)} addresses dropped.`
      );
      res.mutate((d) => ({ ...d, partners: d.partners.filter((q) => q.id !== p.id) }));
      setOpen((o) => (o === p.id ? null : o));
      // the program's totals no longer count it
      res.reload();
    } catch {
      setSaveErr("Network error removing the partner");
    } finally {
      setSaving(null);
      setConfirmRemove(null);
    }
  };

  /**
   * Approves an account for the relay's larger message budget, or its name to show in
   * links, or takes either back; hides it from the list or shows it; or looks for its logo again.
   */
  const save = async (
    id: string,
    change: { relayApproved: boolean } | { approveName: boolean; name?: string } | { hidden: boolean } | { refreshLogo: true }
  ) => {
    setSaving(id);
    setSavingWhat("relayApproved" in change ? "relay" : "hidden" in change ? "hidden" : "refreshLogo" in change ? "logo" : "name");
    setSaveErr(null);
    setLogoNote(null);
    try {
      const r = await fetch("/api/partners/admin", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...change }),
      });
      const json = (await r.json().catch(() => null)) as {
        ok?: boolean;
        data?: {
          partner?: Partial<Pick<AdminPartner, "relayApproved" | "approvedName" | "nameAwaitingApproval" | "hidden" | "logo">>;
          found?: boolean;
          kept?: string;
        };
        error?: { message?: string };
      } | null;
      if (!r.ok || !json?.ok) {
        setSaveErr(json?.error?.message ?? `Saving failed (${r.status})`);
        return;
      }
      const saved = json.data?.partner ?? {};
      if ("refreshLogo" in change) {
        setLogoNote(json.data?.kept === "upload" ? "They uploaded their own logo; it stays." : json.data?.found ? "Logo updated." : "No logo found on their X profile or website.");
      }
      res.mutate((d) => ({
        ...d,
        partners: d.partners.map((p) =>
          p.id === id
            ? {
                ...p,
                relayApproved: saved.relayApproved === true,
                approvedName: saved.approvedName ?? null,
                nameAwaitingApproval: saved.nameAwaitingApproval,
                hidden: "hidden" in change ? saved.hidden === true : p.hidden,
                logo: saved.logo === undefined ? p.logo : saved.logo,
              }
            : p
        ),
      }));
      // a hidden account leaves the program's totals, a shown one comes back into them
      if ("hidden" in change) res.reload();
    } catch {
      setSaveErr("Network error saving the partner");
    } finally {
      setSaving(null);
    }
  };

  if (res.err && !res.data) return <LoadError message={res.err} onRetry={res.reload} />;
  const data = res.data;
  if (!data) return <PanelSkeleton label="Loading partners" />;
  const t = data.totals;
  const test = tier === "testnet";
  const p = data.partners.find((x) => x.id === open) ?? null;
  const usd = (v: number | undefined) => (test ? "Not priced" : fmtUsd(v ?? 0));
  const feesCharged = (c: AdminPartner["feesCharged"]) => (test ? `${n(c?.count ?? 0)} fees` : `${fmtUsd(c?.usd ?? 0)} (${n(c?.count ?? 0)})`);
  const inProgram = data.partners.filter((x) => !x.hidden);
  const hiddenCount = data.partners.length - inProgram.length;
  const listed = showHidden ? data.partners : inProgram;
  const allCharged = inProgram.reduce((s, x) => ({ count: s.count + (x.feesCharged?.count ?? 0), usd: s.usd + (x.feesCharged?.usd ?? 0) }), { count: 0, usd: 0 });
  const waiting = inProgram.filter((x) => x.nameAwaitingApproval).length;

  const rows = listed.map((x) => {
    const xt = x.totals;
    const on = open === x.id;
    const words = statusWords(x);
    return [
      <button
        key="n"
        type="button"
        aria-expanded={on}
        onClick={() => {
          setOpen(on ? null : x.id);
          setConfirmRemove(null);
        }}
        className={`group flex min-w-0 max-w-[240px] items-center gap-2.5 text-left ${x.hidden ? "opacity-60" : ""}`}
      >
        <PartnerMark name={x.name} src={x.logo?.url} size={28} />
        <span className="flex min-w-0 flex-col items-start">
          <span className={`max-w-full truncate text-[14px] underline-offset-4 group-hover:underline ${on ? "font-medium text-foreground underline" : "text-foreground"}`}>{x.name}</span>
          <span className="max-w-full truncate text-[12px] text-faint">{[x.id, ...words].join(" · ")}</span>
        </span>
      </button>,
      n(xt?.privatePayments),
      n(xt?.cashOuts),
      n(xt?.deposits),
      n(xt?.privateSwaps ?? 0),
      usd(xt?.publicVolumeUsd),
      usd(xt?.vaultFeeUsd),
      feesCharged(x.feesCharged),
      xt?.lastActivity ? new Date(xt.lastActivity).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "None yet",
    ];
  });
  const totalRow = [
    "Program",
    n(t?.privatePayments),
    n(t?.cashOuts),
    n(t?.deposits),
    n(t?.privateSwaps ?? 0),
    usd(t?.publicVolumeUsd),
    usd(t?.vaultFeeUsd),
    feesCharged(allCharged),
    "",
  ];

  return (
    <>
      {res.err && <Notice tone="danger">{res.err}. Showing the last answer.</Notice>}

      <BigFigures
        items={[
          { label: "Partners", value: n(inProgram.length) },
          { label: "Private payments", value: n(t?.privatePayments) },
          { label: "Public volume", value: test ? "Not priced" : fmtUsdBig(t?.publicVolumeUsd ?? 0), title: test ? undefined : fmtUsd(t?.publicVolumeUsd ?? 0) },
          { label: "Vault fees", value: test ? "Not priced" : fmtUsdBig(t?.vaultFeeUsd ?? 0), title: test ? undefined : fmtUsd(t?.vaultFeeUsd ?? 0) },
        ]}
      />

      <Panel
        title="Every partner"
        sub={`${n(inProgram.length)} ${inProgram.length === 1 ? "account" : "accounts"}, ${tier}${hiddenCount ? `, ${n(hiddenCount)} hidden` : ""}${waiting ? `. ${n(waiting)} ${waiting === 1 ? "name is" : "names are"} waiting for approval` : ""}. Pick one to see it.`}
        action={
          <>
            {hiddenCount > 0 && (
              <button type="button" aria-pressed={showHidden} onClick={() => setShowHidden((v) => !v)} className="btn btn-quiet btn-sm">
                {showHidden ? "Leave out hidden" : `Show hidden (${n(hiddenCount)})`}
              </button>
            )}
            <CsvLink href={`/api/partners/admin/export?id=all&type=daily&tier=${tier}`}>Daily CSV</CsvLink>
            <CsvLink href={`/api/partners/admin/export?id=all&type=transactions&tier=${tier}`}>Transactions CSV</CsvLink>
          </>
        }
      >
        <DataTable
          headers={["Partner", "Payments", "Cash outs", "Deposits", "Swaps", "Public volume", "Vault fees", "Fees charged", "Last payment"]}
          rows={listed.length ? [...rows, totalRow] : []}
          empty={data.backend === "none" ? "Partner storage is not configured (set Upstash Redis)." : "No partners yet"}
          minWidth={960}
          total
          label="Every partner"
        />
        {removedNote && (
          <p className="mt-3 text-[13px] text-foreground" role="status">
            {removedNote}
          </p>
        )}
        <Note>
          Payments are private payments through partner keys and links; cash outs and deposits are public, and their value is public volume. Vault fees are
          Gloam&apos;s cash-out fee on partner flows. Fees charged are partners&apos; own fees, as reported.{" "}
          {test ? "Testnet: counted, never valued." : "Mainnet only; testnet is counted apart."}
          {data.partners.some((x) => x.migration) ? " Some older activity could not be split into mainnet and testnet; the partner's panel says how much." : ""}
          {hiddenCount ? " Hidden accounts (test accounts) are left out of the Program row and the figures above." : ""}
        </Note>
      </Panel>

      {p && (
        <Panel
          id="partner"
          title={p.name}
          sub={[p.id, ...statusWords(p)].join(" · ")}
          action={
            <button type="button" onClick={() => setOpen(null)} className="btn btn-quiet btn-sm">
              Close
            </button>
          }
        >
          <div className="mb-4 flex flex-wrap items-center gap-4">
            <PartnerMark name={p.name} src={p.logo?.url} size={56} />
            <div className="min-w-0 text-[13.5px] text-mute">
              <p>{p.logo ? LOGO_WORDS[p.logo.source] : "No logo: initials show"}</p>
              <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {p.website && (
                  <a href={p.website} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
                    {siteLabel(p.website)}
                  </a>
                )}
                {p.x && (
                  <a href={xProfileUrl(p.x)} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
                    @{p.x}
                  </a>
                )}
                {!p.website && !p.x && <span className="text-faint">No site or X given</span>}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
            <Fact k="Owner">
              <span title={p.owner}>{shortAddress(p.owner, 4)}</span>
            </Fact>
            <Fact k="Website">
              {p.website ? (
                <a href={p.website} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
                  {p.website.replace(/^https?:\/\//, "")}
                </a>
              ) : (
                <span className="text-faint">None</span>
              )}
            </Fact>
            <Fact k="X">
              {p.x ? (
                <a href={xProfileUrl(p.x)} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
                  @{p.x}
                </a>
              ) : (
                <span className="text-faint">None</span>
              )}
            </Fact>
            <Fact k="Joined">{new Date(p.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</Fact>
            <Fact k="Brought in by">
              API key {n(sourceCount(p.totals, "api"))} · link {n(sourceCount(p.totals, "link"))} · matched on chain {n(sourceCount(p.totals, "chain"))}
            </Fact>
            <Fact k="Keys, codes and addresses">
              {n(p.activeKeys)} keys · {n(p.liveCodes ?? 0)} codes · {n(p.addresses?.total ?? 0)} addresses ({n(p.addresses?.verified ?? 0)} proven)
            </Fact>
            <Fact k="Fee setting">
              <span title="Per private payment, cash out, deposit">
                ${(p.fees.privatePaymentCents / 100).toFixed(2)} · {pct(p.fees.cashoutBps)} · {pct(p.fees.depositBps)}
              </span>
            </Fact>
            <Fact k="Fees arrive on">{feeChainsSet(p.feeTo).join(", ") || <span className="text-faint">No chain yet</span>}</Fact>
            <Fact k="Last payment">{p.totals?.lastActivity ? new Date(p.totals.lastActivity).toLocaleString("en-US") : "None yet"}</Fact>
            <Fact k="Name in links">
              {p.approvedName ?? <span className="text-faint">Not shown</span>}
              {p.nameAwaitingApproval && <span className="text-mute"> · asks to show {p.name}</span>}
            </Fact>
          </dl>

          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {p.nameAwaitingApproval ? (
              <button
                type="button"
                disabled={saving === p.id}
                onClick={() => void save(p.id, { approveName: true, name: p.name })}
                className={`${chip} border-line-strong bg-panel text-foreground hover:border-foreground`}
                title={`Show "${p.name}" in links as a Gloam partner. Check it is the partner's real name, not Gloam or another brand.`}
              >
                <BusyLabel busy={saving === p.id && savingWhat === "name"}>Approve the name</BusyLabel>
              </button>
            ) : p.approvedName ? (
              <button
                type="button"
                disabled={saving === p.id}
                onClick={() => void save(p.id, { approveName: false })}
                className={`${chip} border-line bg-panel text-mute hover:border-line-strong hover:text-foreground`}
                title="Stop showing this name in links. The account and its keys stay."
              >
                <BusyLabel busy={saving === p.id && savingWhat === "name"}>Hide the name</BusyLabel>
              </button>
            ) : null}
            <button
              type="button"
              disabled={saving === p.id}
              onClick={() => void save(p.id, { relayApproved: !p.relayApproved })}
              className={`${chip} ${p.relayApproved ? "border-line bg-panel text-mute hover:border-line-strong hover:text-foreground" : "border-line-strong bg-panel text-foreground hover:border-foreground"}`}
              title={p.relayApproved ? "Their keys use the larger message budget. Click to take it back." : "Their keys share the small message budget. Click to approve."}
            >
              <BusyLabel busy={saving === p.id && savingWhat === "relay"}>{p.relayApproved ? "Take back messages" : "Approve messages"}</BusyLabel>
            </button>
            {(p.x || p.website) && p.logo?.source !== "upload" && (
              <button
                type="button"
                disabled={saving === p.id}
                onClick={() => void save(p.id, { refreshLogo: true })}
                className={`${chip} border-line bg-panel text-mute hover:border-line-strong hover:text-foreground`}
                title="Look for their logo on their X profile, then their website"
              >
                <BusyLabel busy={saving === p.id && savingWhat === "logo"}>Fetch logo</BusyLabel>
              </button>
            )}
            <button
              type="button"
              disabled={saving === p.id}
              onClick={() => void save(p.id, { hidden: !p.hidden })}
              className={`${chip} border-line bg-panel text-mute hover:border-line-strong hover:text-foreground`}
              title={p.hidden ? "Show it in the list and count it in the program again" : "Leave it out of the list and the program's totals (a test account). The account keeps working."}
            >
              <BusyLabel busy={saving === p.id && savingWhat === "hidden"}>{p.hidden ? "Show in list" : "Hide from list"}</BusyLabel>
            </button>
            <span className="flex-1" aria-hidden />
            {confirmRemove === p.id ? (
              <>
                <span className="text-[12.5px] text-mute">Keys and links stop at once.</span>
                <button type="button" disabled={saving === p.id} onClick={() => void remove(p)} className={`${chip} border-danger bg-danger text-white hover:opacity-90`}>
                  <BusyLabel busy={saving === p.id && savingWhat === "remove"}>Remove for good</BusyLabel>
                </button>
                <button type="button" disabled={saving === p.id} onClick={() => setConfirmRemove(null)} className={`${chip} border-transparent text-mute hover:text-foreground`}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={saving === p.id}
                onClick={() => setConfirmRemove(p.id)}
                className={`${chip} border-transparent text-mute hover:border-danger hover:text-danger`}
                title="Ends the account. Keys and links stop at once."
              >
                Remove
              </button>
            )}
          </div>
          {saveErr && (
            <p className="mt-3 text-[13px] text-danger" role="alert">
              {saveErr}
            </p>
          )}
          {logoNote && (
            <p className="mt-3 text-[13px] text-mute" role="status">
              {logoNote}
            </p>
          )}

          <div className="mt-6 border-t border-line pt-6">
            <AdminPartnerDetail key={`${p.id}-${tier}`} id={p.id} tier={tier} onChanged={res.reload} />
          </div>
        </Panel>
      )}
      {!p && saveErr && <Notice tone="danger">{saveErr}</Notice>}

      <AdminBackfill onDone={res.reload} />

      <HowItWorks
        items={[
          "Via API key: payments relayed with a partner key, and deposits partners reported. Checked on chain.",
          "Via link: payments, cash outs and swaps opened from a partner's link. Checked on chain.",
          "Matched on chain: past cash outs to the partner's proven addresses.",
          "Name in links: shows only once approved. A rename needs approving again.",
          "Messages: approved keys get the relay's larger message budget.",
          "Fee setting: per private payment, cash out, deposit. Users pay it on top, as one private payment to the partner's Gloam address, added by the app (links) or the partner's app (API key).",
          "Fees charged: counted once each fee's private payment landed, with the amount reported beside it. Amounts are hidden on chain.",
          "Remove ends the account: keys and links stop, history is kept but not counted. Hide the name keeps the account.",
          "Hide from list: a test account leaves the list and the program's totals. It keeps working; nothing is deleted.",
          "Logo: from the partner's X profile, else its website, or their own upload.",
          "Only public transaction facts are kept. Never a payer's wallet or IP.",
          `Store: ${data.backend}.`,
        ]}
      />
    </>
  );
}
