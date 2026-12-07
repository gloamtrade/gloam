"use client";

import { useState, type FormEvent } from "react";
import { portal, PortalError, type KeyView } from "./client";
import { KeyText } from "@/components/partners/KeyText";
import { ago, Card, CopyButton, fullDate, Notice } from "./ui";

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
    <li data-live={k.env === "live" && !revoked} className={`gl-key-row px-5 py-5 sm:px-6 ${revoked ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              className="flex flex-wrap items-center gap-2"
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
                aria-label="Key name"
                className="gl-input h-10 max-w-[260px] text-[14px]"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
              <button type="submit" disabled={busy || !name.trim()} className="btn btn-ink btn-sm">
                Save
              </button>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => (setEditing(false), setName(k.name))}>
                Cancel
              </button>
            </form>
          ) : (
            <p className="flex min-w-0 items-center gap-2 text-[15px] text-foreground">
              <span className="truncate">{k.name}</span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[11.5px] ${
                  k.env === "live" && !revoked ? "bg-sealed-soft text-sealed" : "bg-panel text-mute"
                }`}
              >
                {k.env === "test" ? "Test" : "Live"}
              </span>
              {revoked && <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-[11.5px] text-danger">Revoked</span>}
            </p>
          )}
          <p className="mt-3 overflow-hidden text-[17px] font-light leading-none tracking-[-0.01em] sm:text-[21px]">
            <KeyText display={k.display} dots={8} />
          </p>
          <p className="mt-3 text-[12.5px] text-mute">
            <span title={fullDate(k.createdAt)}>
              {k.rotatedAt ? "Rotated" : "Made"} {ago(k.rotatedAt ?? k.createdAt)}
            </span>
            <span aria-hidden> · </span>
            {revoked ? `Revoked ${ago(k.revokedAt)}` : k.lastUsedAt ? `Last used ${ago(k.lastUsedAt)}` : "Not used yet"}
          </p>
        </div>
        {!revoked && !editing && (
          <div className="flex shrink-0 items-center gap-1 max-sm:-ml-3 max-sm:w-full sm:justify-end">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(true)}>
              Rename
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setConfirm("rotate")}>
              Rotate
            </button>
            <button type="button" className="btn btn-quiet btn-sm text-danger" onClick={() => setConfirm("revoke")}>
              Revoke
            </button>
          </div>
        )}
      </div>

      {confirm && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl bg-panel px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13.5px] leading-relaxed text-soft">
            {confirm === "rotate"
              ? "Rotate makes a new secret for this key. The current secret stops working at once, so update your server first."
              : "Revoke stops this key for good. Requests with it will fail straight away."}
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
        <div className="mt-3">
          <Notice tone="danger">{err}</Notice>
        </div>
      )}
    </li>
  );
}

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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const active = (keys ?? []).filter((k) => k.revokedAt === null).length;

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Once Gloam runs on a mainnet the form has a live key button (first, so Enter makes one) and a test key button.
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const env = liveKeys && submitter?.value !== "test" ? "live" : "test";
    setBusy(true);
    setErr(null);
    try {
      const r = await portal<{ secret: string; key: KeyView }>("/keys", { method: "POST", body: { name: name.trim() || "Server", env } });
      setReveal({ name: r.key.name, secret: r.secret, rotated: false });
      setName("");
      onChanged();
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not make a key. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {reveal && <SecretReveal reveal={reveal} onDone={() => setReveal(null)} />}

      <Card title="New key" action={<span className="tnum text-[12.5px] text-mute">{active} of {maxActive} active</span>}>
        <form onSubmit={create} className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <label htmlFor="key-name" className="sr-only">
              Key name
            </label>
            <input
              id="key-name"
              className="gl-input"
              placeholder="Name it for where it lives, like Production server"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {liveKeys ? (
            <div className="flex shrink-0 flex-wrap gap-2">
              <button type="submit" value="live" disabled={busy || active >= maxActive} className="btn btn-ink btn-lg">
                {busy ? "Making…" : "Make a live key"}
              </button>
              <button type="submit" value="test" disabled={busy || active >= maxActive} className="btn btn-quiet btn-lg">
                Make a test key
              </button>
            </div>
          ) : (
            <button type="submit" disabled={busy || active >= maxActive} className="btn btn-ink btn-lg shrink-0">
              {busy ? "Making…" : "Make a test key"}
            </button>
          )}
        </form>
        <p className="mt-3 text-[12.5px] leading-relaxed text-mute">
          {liveKeys
            ? "Live keys (gloam_live_) work on mainnet, test keys (gloam_test_) on the testnets."
            : "Test keys (gloam_test_) work on the testnets. Live keys (gloam_live_) open when Gloam launches on mainnet."}{" "}
          The API does not answer browsers on other sites.
        </p>
        {err && (
          <div className="mt-3">
            <Notice tone="danger">{err}</Notice>
          </div>
        )}
      </Card>

      <section aria-labelledby="your-keys">
        <h2 id="your-keys" className="mb-3 mt-8 text-[15px] font-medium text-foreground">
          Your keys
        </h2>
        {keys === null ? (
          <div className="gl-key-row h-[132px] motion-safe:animate-pulse" aria-busy="true" />
        ) : keys.length === 0 ? (
          <div className="gl-key-row px-5 py-12 text-center sm:px-6">
            <p className="text-[15px] text-foreground">No keys yet</p>
            <p className="mt-1.5 text-[13.5px] text-mute">Name one above and make it. It is shown once, so have your server ready.</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {keys.map((k) => (
              <KeyRow key={k.id} k={k} onChanged={onChanged} onReveal={setReveal} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
