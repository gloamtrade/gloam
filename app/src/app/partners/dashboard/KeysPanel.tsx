"use client";

import { useState, type FormEvent } from "react";
import { portal, PortalError, type KeyView } from "./client";
import { KeyText } from "@/components/partners/KeyText";
import { ago, CopyButton, fullDate, Notice } from "./ui";

type Reveal = { name: string; secret: string; rotated: boolean };

function SecretReveal({ reveal, onDone }: { reveal: Reveal; onDone: () => void }) {
  return (
    <div className="gl-key p-5 sm:p-7" role="status">
      <p className="text-[15px] text-foreground">
        {reveal.rotated ? `New secret for "${reveal.name}"` : `Your new key, "${reveal.name}"`}
      </p>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-mute">
        Copy it now and keep it on your server. This is the only time it is shown; Gloam keeps a fingerprint of it, not the key.
        {reveal.rotated ? " The old secret has already stopped working." : ""}
      </p>
      <div className="mt-4 flex min-w-0 items-center gap-1 rounded-xl bg-surface py-1 pl-4 pr-1">
        <span data-testid="key-secret" className="tnum min-w-0 flex-1 select-all py-2 text-[13.5px] leading-snug text-foreground [overflow-wrap:anywhere]">
          {reveal.secret}
        </span>
        <CopyButton text={reveal.secret} label="Copy key" />
      </div>
      <button type="button" onClick={onDone} className="btn btn-ink btn-sm mt-4">
        I saved it
      </button>
    </div>
  );
}

type Filter = "all" | "live" | "test" | "revoked";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["live", "Live"],
  ["test", "Test"],
  ["revoked", "Revoked"],
];

function matches(k: KeyView, f: Filter): boolean {
  if (f === "all") return true;
  if (f === "revoked") return k.revokedAt !== null;
  return k.revokedAt === null && k.env === f;
}

function KeyRow({ k, onChanged, onReveal }: { k: KeyView; onChanged: () => void; onReveal: (r: Reveal) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(k.name);
  const [confirm, setConfirm] = useState<"rotate" | "revoke" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const revoked = k.revokedAt !== null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <tr data-live={k.env === "live" && !revoked} className={`border-b border-line align-middle ${confirm || err ? "" : "last:border-0"} ${revoked ? "text-mute" : ""}`}>
        <td className="h-[64px] py-2 pl-5 pr-4 sm:pl-6">
          {editing ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await portal(`/keys/${k.id}`, { method: "PATCH", body: { name } });
                  setEditing(false);
                  onChanged();
                });
              }}
            >
              <input
                aria-label="Key label"
                className="gl-input h-9 w-[180px] text-[14px]"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
              <button type="submit" disabled={busy || !name.trim()} className="btn btn-ink btn-sm h-9 px-3">
                Save
              </button>
              <button type="button" className="btn btn-quiet btn-sm h-9 px-3" onClick={() => (setEditing(false), setName(k.name))}>
                Cancel
              </button>
            </form>
          ) : (
            <span className={`block max-w-[220px] truncate text-[14.5px] ${revoked ? "text-mute" : "text-foreground"}`} title={k.name}>
              {k.name}
            </span>
          )}
        </td>
        <td className="px-4 text-[13.5px]">
          <KeyText display={k.display} dots={8} className={revoked ? "opacity-60" : ""} />
        </td>
        <td className="px-4">
          <span className={`rounded-full px-2 py-0.5 text-[12px] ${k.env === "live" && !revoked ? "bg-sealed-soft text-sealed" : "bg-surface text-mute"}`}>
            {k.env === "live" ? "Live" : "Test"}
          </span>
        </td>
        <td className="px-4">
          <span className="inline-flex items-center gap-2 text-[13.5px]">
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${revoked ? "bg-danger" : "bg-sealed"}`} />
            <span className={revoked ? "text-danger" : "text-foreground"}>{revoked ? "Revoked" : "Active"}</span>
          </span>
        </td>
        <td className="tnum px-4 text-[13.5px] text-soft">
          <span title={fullDate(k.rotatedAt ?? k.createdAt)}>
            {k.rotatedAt ? "Rotated " : ""}
            {ago(k.rotatedAt ?? k.createdAt)}
          </span>
        </td>
        <td className="tnum px-4 text-[13.5px] text-soft">
          {revoked ? <span title={fullDate(k.revokedAt!)}>Revoked {ago(k.revokedAt)}</span> : k.lastUsedAt ? ago(k.lastUsedAt) : "Not used yet"}
        </td>
        <td className="py-2 pl-2 pr-3 text-right sm:pr-4">
          {!revoked && !editing && (
            <span className="inline-flex items-center gap-0.5">
              <button type="button" className="btn btn-quiet btn-sm h-9 px-3" onClick={() => setEditing(true)}>
                Rename
              </button>
              <button type="button" className="btn btn-quiet btn-sm h-9 px-3" onClick={() => setConfirm("rotate")}>
                Rotate
              </button>
              <button type="button" className="btn btn-quiet btn-sm h-9 px-3 text-danger" onClick={() => setConfirm("revoke")}>
                Revoke
              </button>
            </span>
          )}
        </td>
      </tr>
      {(confirm || err) && (
        <tr className="border-b border-line last:border-0">
          <td colSpan={7} className="px-5 pb-4 sm:px-6">
            {confirm && (
              <div className="flex flex-col gap-3 rounded-xl bg-surface px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[13.5px] leading-relaxed text-soft">
                  {confirm === "rotate"
                    ? `Rotate makes a new secret for "${k.name}". The current secret stops working at once, so update your server first.`
                    : `Revoke stops "${k.name}" for good. Requests with it fail straight away.`}
                </p>
                <div className="flex shrink-0 gap-2">
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setConfirm(null)}>
                    Keep it
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={`btn btn-sm ${confirm === "revoke" ? "btn-danger" : "btn-ink"}`}
                    onClick={() =>
                      void run(async () => {
                        if (confirm === "rotate") {
                          const r = await portal<{ secret: string; key: KeyView }>(`/keys/${k.id}/rotate`, { method: "POST", body: {} });
                          onReveal({ name: r.key.name, secret: r.secret, rotated: true });
                        } else {
                          await portal(`/keys/${k.id}`, { method: "DELETE", body: {} });
                        }
                        setConfirm(null);
                        onChanged();
                      })
                    }
                  >
                    {busy ? "Working…" : confirm === "rotate" ? "Rotate key" : "Revoke key"}
                  </button>
                </div>
              </div>
            )}
            {err && (
              <div className={confirm ? "mt-3" : ""}>
                <Notice tone="danger">{err}</Notice>
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

const KEY_TYPES: { env: "live" | "test"; label: string; hint: string }[] = [
  { env: "live", label: "Live", hint: "Mainnet. Payments it relays count to you." },
  { env: "test", label: "Test", hint: "Testnets, for building and trying your flows first." },
];

export function KeysPanel({
  keys,
  maxActive,
  liveKeys,
  onChanged,
}: {
  keys: KeyView[] | null;
  maxActive: number;
  liveKeys: boolean;
  onChanged: () => void;
}) {
  const [name, setName] = useState("");
  const [env, setEnv] = useState<"live" | "test" | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const active = (keys ?? []).filter((k) => k.revokedAt === null).length;
  const full = active >= maxActive;
  const nameProblem = !name.trim() ? "Give the key a label, like Production server." : null;
  const typeProblem = !env ? "Pick a key type." : null;
  const shown = (keys ?? []).filter((k) => matches(k, filter));

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setTried(true);
    if (nameProblem || typeProblem || full) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await portal<{ secret: string; key: KeyView }>("/keys", { method: "POST", body: { name: name.trim(), env } });
      setReveal({ name: r.key.name, secret: r.secret, rotated: false });
      setName("");
      setEnv(null);
      setTried(false);
      onChanged();
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not create a key. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      {reveal && <SecretReveal reveal={reveal} onDone={() => setReveal(null)} />}

      <form onSubmit={create} noValidate className="gl-card max-w-[560px] p-5 sm:p-7" aria-labelledby="new-key">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="new-key" className="text-[16px] font-medium text-foreground">
            Request a new API key
          </h2>
          <span className="tnum text-[12.5px] text-mute">
            {keys ? `${active} of ${maxActive} active` : ""}
          </span>
        </div>

        <label htmlFor="key-name" className="mt-6 block text-[13.5px] text-soft">
          Key label
        </label>
        <input
          id="key-name"
          className="gl-input mt-2"
          placeholder="Production server"
          value={name}
          maxLength={40}
          aria-invalid={tried && Boolean(nameProblem)}
          aria-describedby={tried && nameProblem ? "key-name-err" : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        {tried && nameProblem && (
          <p id="key-name-err" className="mt-1.5 text-[12.5px] text-danger">
            {nameProblem}
          </p>
        )}

        <fieldset className="mt-6">
          <legend className="text-[13.5px] text-soft">Key type</legend>
          <div className="mt-2 overflow-hidden rounded-[14px] border border-line">
            {KEY_TYPES.map((t, i) => {
              const off = t.env === "live" && !liveKeys;
              return (
                <label
                  key={t.env}
                  className={`flex min-h-[64px] cursor-pointer items-center gap-3.5 px-4 py-3 transition-colors ${i > 0 ? "border-t border-line" : ""} ${
                    off ? "cursor-not-allowed opacity-55" : env === t.env ? "bg-surface" : "hover:bg-surface/60"
                  }`}
                >
                  <input
                    type="radio"
                    name="key-env"
                    value={t.env}
                    checked={env === t.env}
                    disabled={off}
                    onChange={() => setEnv(t.env)}
                    className="h-[18px] w-[18px] shrink-0 accent-[var(--foreground)]"
                  />
                  <span className="min-w-0">
                    <span className="block text-[14.5px] text-foreground">
                      {t.label} <span className="tnum text-[12.5px] text-mute">gloam_{t.env}_</span>
                    </span>
                    <span className="block text-[12.5px] leading-snug text-mute">
                      {off ? "Opens when Gloam runs on mainnet." : t.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          {tried && typeProblem && <p className="mt-1.5 text-[12.5px] text-danger">{typeProblem}</p>}
        </fieldset>

        {full && (
          <div className="mt-5">
            <Notice tone="warn">You have {maxActive} active keys, the most there can be. Revoke one you no longer use to create another.</Notice>
          </div>
        )}
        {err && (
          <div className="mt-5">
            <Notice tone="danger">{err}</Notice>
          </div>
        )}
        <button type="submit" disabled={busy || full} aria-busy={busy} className="btn btn-ink btn-lg mt-6">
          {busy ? "Creating…" : "Create API key"}
        </button>
        <p className="mt-3 text-[12.5px] leading-relaxed text-mute">The secret is shown once. Keep it on your server: the API does not answer browsers on other sites.</p>
      </form>

      <section aria-labelledby="your-keys" className="space-y-4">
        <h2 id="your-keys" className="sr-only">
          Your keys
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-mute">Filter by type</span>
          {FILTERS.map(([f, label]) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`h-9 rounded-full border px-3.5 text-[13px] transition-colors ${
                filter === f ? "border-foreground bg-foreground text-background" : "border-line bg-panel text-soft hover:border-line-strong hover:text-foreground"
              }`}
            >
              {label}
              {keys && f !== "all" ? <span className="tnum ml-1.5 opacity-60">{keys.filter((k) => matches(k, f)).length}</span> : null}
            </button>
          ))}
        </div>

        <div className="gl-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left">
              <thead className="border-b border-line">
                <tr>
                  {["Label", "Key", "Type", "Status", "Created", "Last used", ""].map((h, i) => (
                    <th key={`${h}-${i}`} className={`whitespace-nowrap py-3 text-[12.5px] font-normal text-mute ${i === 0 ? "pl-5 pr-4 sm:pl-6" : "px-4"}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {keys === null ? (
                  <tr>
                    <td colSpan={7} className="p-5 sm:p-6">
                      <div className="h-10 rounded-lg bg-surface motion-safe:animate-pulse" aria-busy="true" />
                    </td>
                  </tr>
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-14 text-center">
                      <p className="text-[15px] text-foreground">{keys.length === 0 ? "No API keys yet" : "No keys of this type"}</p>
                      <p className="mx-auto mt-1.5 max-w-[44ch] text-[13.5px] text-mute">
                        {keys.length === 0 ? "Create one above. Its secret is shown once, so have your server ready." : "Pick another filter to see the rest."}
                      </p>
                    </td>
                  </tr>
                ) : (
                  shown.map((k) => <KeyRow key={k.id} k={k} onChanged={onChanged} onReveal={setReveal} />)
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
