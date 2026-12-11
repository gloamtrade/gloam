"use client";

/**
 * The partner program, top to bottom: four figures, one table with every
 * partner and the program's total (each row with Approve while something waits,
 * and Delete), the chosen partner's facts and actions (name in links, messages,
 * remove, delete) over their breakdown, codes and addresses, then the on-chain match.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { HowItWorks } from "@/components/ui/HowItWorks";
import { PartnerMark, siteLabel, xProfileUrl } from "@/components/partners/PartnerMark";
import { BusyLabel } from "@/components/ui/Spinner";
import { shortAddress } from "@/lib/chain";
import { feeChainsSet } from "@/lib/partnerNetworks";
import { AdminBackfill, AdminPartnerDetail } from "../AdminPartnerDetail";
import { useAdminResource, waitsForApproval, type Env } from "../data";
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

/** What one Approve click approves, in words. */
function approveWords(p: AdminPartner): string {
  const what = [p.nameAwaitingApproval ? `the name "${p.name}"` : "", p.relayApproved ? "" : "messages"].filter(Boolean);
  return `Approve ${what.join(" and ")}`;
}

type Saved = Partial<Pick<AdminPartner, "relayApproved" | "approvedName" | "nameAwaitingApproval" | "hidden" | "logo">>;

type Envelope<T> = { ok?: boolean; data?: T; error?: { message?: string } };

/** One admin change to a partner (POST /api/partners/admin). Throws an Error that says what went wrong. */
async function postPartner<T>(body: Record<string, unknown>, failed: string, offline: string): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api/partners/admin", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(offline);
  }
  const json = (await r.json().catch(() => null)) as Envelope<T> | null;
  if (!r.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? `${failed} (${r.status})`);
  return json.data;
}

/** "1 key", "3 keys". */
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;

/** What is approved, waiting or hidden, said in words after the name. */
function statusWords(p: AdminPartner): string[] {
  return [
    p.hidden ? "Hidden" : "",
    p.nameAwaitingApproval ? "Name waiting" : p.approvedName ? "Name shown" : "",
    p.relayApproved ? "Messages approved" : "",
  ].filter(Boolean);
}

const LOGO_WORDS: Record<"x" | "site" | "upload", string> = { x: "From their X profile", site: "From their website", upload: "Uploaded by them" };

/**
 * The in-page check before a delete: what goes, that it can't be undone, and a
 * second button that deletes. Takes focus when it opens, so a keyboard and a
 * screen reader land on it.
 */
function DeleteConfirm({ p, busy, onDelete, onCancel }: { p: AdminPartner; busy: boolean; onDelete: () => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
    box.current?.focus({ preventScroll: true });
  }, []);
  const keys = p.activeKeys;
  const codes = p.liveCodes ?? 0;
  const addrs = p.addresses?.total ?? 0;
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-labelledby={`delete-${p.id}-title`}
      className="mt-4 rounded-[14px] border border-danger/40 bg-danger-soft px-4 py-4 text-[13.5px] leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-danger/40"
    >
      <p id={`delete-${p.id}-title`} className="font-medium">
        Delete {p.name} for good?
      </p>
      <p className="mt-1 text-soft">This deletes, from Gloam&apos;s records:</p>
      <ul className="mt-1 list-disc pl-5 text-soft">
        <li>the account, its profile and logo</li>
        <li>
          its API keys and link codes, which stop working at once ({plural(keys, "active key")}, {plural(codes, "live code")})
        </li>
        <li>its receiving addresses ({n(addrs)})</li>
        <li>its activity, transaction log, fees and counters</li>
      </ul>
      <p className="mt-2 text-soft">
        It can&apos;t be undone. On-chain history stays. The owner wallet ({shortAddress(p.owner, 4)}) can sign up again as a new account.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onDelete}
          className={`${chip} border-danger bg-danger text-white hover:opacity-90 dark:text-background`}
        >
          <BusyLabel busy={busy}>Delete for good</BusyLabel>
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className={`${chip} border-transparent text-mute hover:text-foreground`}>
          Cancel
        </button>
      </div>
    </div>
  );
}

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
  const [savingWhat, setSavingWhat] = useState<"relay" | "name" | "remove" | "hidden" | "logo" | "approve" | "delete" | null>(null);
  /** Hidden accounts (test accounts) show in the table only when asked. */
  const [showHidden, setShowHidden] = useState(false);
  const [logoNote, setLogoNote] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The account whose Remove was clicked once: a second click removes it. */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  /** The account whose Delete was clicked, and where: its row in the list, or its open panel. */
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; from: "row" | "panel" } | null>(null);
  const [removedNote, setRemovedNote] = useState<string | null>(null);
  /** What went wrong with a row's own button (Approve, Delete), shown under the list. */
  const [rowErr, setRowErr] = useState<string | null>(null);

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

  /** A partner's row as the server now has it. */
  const applySaved = (id: string, saved: Saved, hiddenChanged = false) =>
    res.mutate((d) => ({
      ...d,
      partners: d.partners.map((q) =>
        q.id === id
          ? {
              ...q,
              relayApproved: saved.relayApproved === true,
              approvedName: saved.approvedName ?? null,
              nameAwaitingApproval: saved.nameAwaitingApproval,
              hidden: hiddenChanged ? saved.hidden === true : q.hidden,
              logo: saved.logo === undefined ? q.logo : saved.logo,
            }
          : q
      ),
    }));

  /**
   * Approve on a row: what the account waits for, in one click, through the same calls
   * as the panel's buttons. The name first (it can be refused: renamed since the list
   * loaded, or not a plain name), then messages; a refusal stops there and says why.
   */
  const approve = async (p: AdminPartner) => {
    setSaving(p.id);
    setSavingWhat("approve");
    setRowErr(null);
    setSaveErr(null);
    try {
      if (p.nameAwaitingApproval) {
        const d = await postPartner<{ partner?: Saved }>({ id: p.id, approveName: true, name: p.name }, "Approving the name failed", "Network error approving the name");
        applySaved(p.id, d.partner ?? {});
      }
      if (!p.relayApproved) {
        const d = await postPartner<{ partner?: Saved }>({ id: p.id, relayApproved: true }, "Approving messages failed", "Network error approving messages");
        applySaved(p.id, d.partner ?? {});
      }
    } catch (e) {
      setRowErr(`${p.name}: ${e instanceof Error ? e.message : "Approving failed"}`);
    } finally {
      setSaving(null);
    }
  };

  /** Deletes an account for good (lib/partnerDelete), after the in-page check. */
  const del = async (p: AdminPartner, from: "row" | "panel") => {
    setSaving(p.id);
    setSavingWhat("delete");
    setRowErr(null);
    setSaveErr(null);
    setRemovedNote(null);
    try {
      const d = await postPartner<{ deleted?: { keys?: number; codes?: number; addresses?: number; activity?: number } }>(
        { id: p.id, delete: true },
        "Deleting failed",
        "Network error deleting the partner"
      );
      const x = d.deleted ?? {};
      setRemovedNote(
        `Deleted ${p.name} for good: ${plural(x.keys ?? 0, "key")}, ${plural(x.codes ?? 0, "link code")}, ${plural(x.addresses ?? 0, "address", "addresses")} and ${plural(x.activity ?? 0, "activity record")}. The wallet can sign up again.`
      );
      setConfirmDelete(null);
      res.mutate((dd) => ({ ...dd, partners: dd.partners.filter((q) => q.id !== p.id) }));
      setOpen((o) => (o === p.id ? null : o));
      // the program's totals no longer count it
      res.reload();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Deleting failed";
      if (from === "panel") setSaveErr(msg);
      else setRowErr(`${p.name}: ${msg}`);
    } finally {
      setSaving(null);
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
      const data = await postPartner<{ partner?: Saved; found?: boolean; kept?: string }>({ id, ...change }, "Saving failed", "Network error saving the partner");
      if ("refreshLogo" in change) {
        setLogoNote(data.kept === "upload" ? "They uploaded their own logo; it stays." : data.found ? "Logo updated." : "No logo found on their X profile or website.");
      }
      applySaved(id, data.partner ?? {}, "hidden" in change);
      // a hidden account leaves the program's totals, a shown one comes back into them
      if ("hidden" in change) res.reload();
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : "Saving failed");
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
    const busy = saving === x.id;
    const deleting = confirmDelete?.id === x.id && confirmDelete.from === "row";
    return [
      <div key="n" className="flex items-center gap-3">
        <button
          type="button"
          aria-expanded={on}
          onClick={() => {
            setOpen(on ? null : x.id);
            setConfirmRemove(null);
            setConfirmDelete((c) => (c?.from === "panel" ? null : c));
          }}
          className={`group flex w-[220px] min-w-0 items-center gap-2.5 text-left ${x.hidden ? "opacity-60" : ""}`}
        >
          <PartnerMark name={x.name} src={x.logo?.url} size={28} />
          <span className="flex min-w-0 flex-col items-start">
            <span className={`max-w-full truncate text-[14px] underline-offset-4 group-hover:underline ${on ? "font-medium text-foreground underline" : "text-foreground"}`}>{x.name}</span>
            {/* the state first, so a narrow row still shows it once an approval lands; the id after */}
            <span className="max-w-full truncate text-[12px] text-faint" title={[...words, x.id].join(" · ")}>
              {[...words, x.id].join(" · ")}
            </span>
          </span>
        </button>
        {/* Delete keeps its place on every row; Approve sits before it while something waits */}
        <span className="flex w-[144px] shrink-0 items-center justify-end gap-1.5">
          {waitsForApproval(x) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void approve(x)}
              className={`${chip} border-line-strong bg-panel text-foreground hover:border-foreground`}
              aria-label={`${approveWords(x)} for ${x.name}`}
              title={`${approveWords(x)}.${x.nameAwaitingApproval ? " Check it is the partner's real name, not Gloam or another brand." : ""}`}
            >
              <BusyLabel busy={busy && savingWhat === "approve"}>Approve</BusyLabel>
            </button>
          )}
          <button
            type="button"
            id={`delete-row-${x.id}`}
            disabled={busy}
            aria-expanded={deleting}
            onClick={() => {
              setRowErr(null);
              setConfirmRemove(null);
              setConfirmDelete(deleting ? null : { id: x.id, from: "row" });
            }}
            className={`${chip} ${deleting ? "border-danger text-danger" : "border-transparent text-mute hover:border-danger hover:text-danger"}`}
            aria-label={`Delete ${x.name}`}
            title="Deletes the account and its records for good. Asks first."
          >
            Delete
          </button>
        </span>
      </div>,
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
          minWidth={1080}
          total
          label="Every partner"
        />
        {(() => {
          const target = confirmDelete?.from === "row" ? data.partners.find((x) => x.id === confirmDelete.id) : undefined;
          return target ? (
            <DeleteConfirm
              key={target.id}
              p={target}
              busy={saving === target.id && savingWhat === "delete"}
              onDelete={() => void del(target, "row")}
              onCancel={() => {
                setConfirmDelete(null);
                document.getElementById(`delete-row-${target.id}`)?.focus();
              }}
            />
          ) : null;
        })()}
        {rowErr && (
          <p className="mt-3 text-[13px] text-danger" role="alert">
            {rowErr}
          </p>
        )}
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
            <button
              type="button"
              onClick={() => {
                setOpen(null);
                setConfirmDelete((c) => (c?.from === "panel" ? null : c));
              }}
              className="btn btn-quiet btn-sm"
            >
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
            <button
              type="button"
              id={`delete-panel-${p.id}`}
              disabled={saving === p.id}
              aria-expanded={confirmDelete?.id === p.id && confirmDelete.from === "panel"}
              onClick={() => {
                setConfirmRemove(null);
                setSaveErr(null);
                setConfirmDelete((c) => (c?.id === p.id && c.from === "panel" ? null : { id: p.id, from: "panel" }));
              }}
              className={`${chip} ${confirmDelete?.id === p.id && confirmDelete.from === "panel" ? "border-danger text-danger" : "border-transparent text-mute hover:border-danger hover:text-danger"}`}
              title="Deletes the account and its records for good. Asks first."
            >
              Delete
            </button>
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
                onClick={() => {
                  setConfirmDelete(null);
                  setConfirmRemove(p.id);
                }}
                className={`${chip} border-transparent text-mute hover:border-danger hover:text-danger`}
                title="Ends the account. Keys and links stop at once."
              >
                Remove
              </button>
            )}
          </div>
          {confirmDelete?.id === p.id && confirmDelete.from === "panel" && (
            <DeleteConfirm
              key={p.id}
              p={p}
              busy={saving === p.id && savingWhat === "delete"}
              onDelete={() => void del(p, "panel")}
              onCancel={() => {
                setConfirmDelete(null);
                document.getElementById(`delete-panel-${p.id}`)?.focus();
              }}
            />
          )}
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
          "Approve on a row: approves what the account waits for, its name in links and messages, in one click.",
          "Remove ends the account: keys and links stop, history is kept but not counted. Hide the name keeps the account.",
          "Delete erases the account and its records for good: keys, codes, profile, logo, activity and counters. It asks first. The wallet can sign up again.",
          "Hide from list: a test account leaves the list and the program's totals. It keeps working; nothing is deleted.",
          "Logo: from the partner's X profile, else its website, or their own upload.",
          "Only public transaction facts are kept. Never a payer's wallet or IP.",
          `Store: ${data.backend}.`,
        ]}
      />
    </>
  );
}
