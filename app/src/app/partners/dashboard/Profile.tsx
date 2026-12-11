"use client";

import { useRef, useState, type FormEvent } from "react";
import { PartnerMark, siteLabel, xProfileUrl } from "@/components/partners/PartnerMark";
import { Spinner } from "@/components/ui/Spinner";
import { portal, PortalError, type PartnerAccount } from "./client";
import { Card, Field, Notice } from "./ui";

/** The largest upload, as the server keeps it (lib/partnerLogo LOGO_MAX_BYTES). */
const UPLOAD_MAX = 256 * 1024;
const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

type LogoAnswer = { partner: PartnerAccount; found?: boolean; source?: "x" | "site" | "upload"; kept?: "upload" };

/**
 * Looks for the account's logo on its X profile, then its website, and keeps it
 * (POST /api/partners/logo). An uploaded logo stays. Never throws: no logo found,
 * or the search failing, leaves the account as it was.
 */
export async function findLogo(): Promise<LogoAnswer | null> {
  try {
    return await portal<LogoAnswer>("/logo", { method: "POST", body: { action: "fetch", keepUpload: true } });
  } catch {
    return null;
  }
}

/** A quick check before the server's own (lib/partners cleanXHandle): a handle, or an x.com or twitter.com link. */
export function xLooksRight(v: string): boolean {
  const s = v.trim();
  if (!s) return true;
  return /^@?[A-Za-z0-9_]{1,15}$/.test(s) || /^(https?:\/\/)?(www\.|mobile\.)?(x|twitter)\.com\/@?[A-Za-z0-9_]{1,15}\/?(\?.*)?$/i.test(s);
}

const SOURCE_WORDS: Record<"x" | "site" | "upload", string> = {
  x: "From your X profile.",
  site: "From your website.",
  upload: "Uploaded by you.",
};

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function Profile({ partner, onSaved }: { partner: PartnerAccount; onSaved: (p: PartnerAccount) => void }) {
  const [name, setName] = useState(partner.name);
  const [website, setWebsite] = useState(partner.website ?? "");
  const [x, setX] = useState(partner.x ? `@${partner.x}` : "");
  /** "found": the search a save starts, apart from the Find my logo button's. */
  const [busy, setBusy] = useState<null | "save" | "found" | "find" | "upload" | "remove">(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const xBad = !xLooksRight(x);
  const logo = partner.logo ?? null;

  function done(p: PartnerAccount, message: string | null) {
    onSaved(p);
    setNote(message);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setNote(null);
    if (xBad) return setErr("That is not an X handle. Use letters, digits and _, up to 15, like @yourapp.");
    setBusy("save");
    try {
      const r = await portal<{ partner: PartnerAccount }>("/account", { method: "PUT", body: { name, website, x } });
      setName(r.partner.name);
      setWebsite(r.partner.website ?? "");
      setX(r.partner.x ? `@${r.partner.x}` : "");
      const changed = r.partner.website !== partner.website || (r.partner.x ?? null) !== (partner.x ?? null);
      // a new site or X: look for the logo there, unless the partner uploaded one
      if (changed && (r.partner.website || r.partner.x) && logo?.source !== "upload") {
        setBusy("found");
        const l = await findLogo();
        const from = l?.source === "site" ? "your website" : "your X profile";
        done(l?.partner ?? r.partner, l?.found ? `Saved. Your logo now comes from ${from}.` : "Saved. No logo found there, so your initials show. You can upload one.");
      } else {
        done(r.partner, "Saved.");
      }
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not save. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function find() {
    setErr(null);
    setNote(null);
    setBusy("find");
    try {
      const r = await portal<LogoAnswer>("/logo", { method: "POST", body: { action: "fetch" } });
      done(r.partner, r.found ? `Found it. ${SOURCE_WORDS[r.source ?? "x"]}` : "No logo found on your X profile or website. You can upload one.");
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not look for your logo. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function upload(f: File | undefined) {
    if (file.current) file.current.value = "";
    if (!f) return;
    setErr(null);
    setNote(null);
    if (!UPLOAD_TYPES.includes(f.type)) return setErr("Use a PNG, JPEG, WebP or GIF image.");
    if (f.size > UPLOAD_MAX) return setErr("The image is larger than 256 KB. Use a smaller one.");
    setBusy("upload");
    try {
      const image = await readAsDataUrl(f);
      const r = await portal<LogoAnswer>("/logo", { method: "POST", body: { action: "upload", image } });
      done(r.partner, "Uploaded. This is your logo now.");
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not upload the image. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setErr(null);
    setNote(null);
    setBusy("remove");
    try {
      const r = await portal<LogoAnswer>("/logo", { method: "POST", body: { action: "remove" } });
      done(r.partner, "Removed. Your initials show instead.");
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not remove the logo. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Logo" foot="Taken from your X profile, else your website. PNG, JPEG, WebP or GIF up to 256 KB to upload your own.">
        <div className="flex flex-wrap items-center gap-5">
          <PartnerMark name={partner.name} src={logo?.url} size={72} />
          <div className="min-w-0 flex-1">
            <p className="text-[14.5px] text-foreground">{logo ? SOURCE_WORDS[logo.source] : "No logo yet. Your initials show."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void find()}
                disabled={busy !== null || (!partner.x && !partner.website)}
                title={!partner.x && !partner.website ? "Add your X profile or website first" : undefined}
                className="btn btn-ghost btn-sm"
              >
                {busy === "find" && <Spinner />}
                {busy === "find" ? "Looking…" : "Find my logo"}
              </button>
              <button type="button" onClick={() => file.current?.click()} disabled={busy !== null} className="btn btn-ghost btn-sm">
                {busy === "upload" && <Spinner />}
                {busy === "upload" ? "Uploading…" : "Upload"}
              </button>
              {logo && (
                <button type="button" onClick={() => void remove()} disabled={busy !== null} className="btn btn-quiet btn-sm">
                  Remove
                </button>
              )}
              <input
                ref={file}
                type="file"
                accept={UPLOAD_TYPES.join(",")}
                className="sr-only"
                tabIndex={-1}
                aria-label="Upload a logo"
                onChange={(e) => void upload(e.target.files?.[0])}
              />
            </div>
          </div>
        </div>
      </Card>

      <form onSubmit={save} className="space-y-4" noValidate>
        <Card title="Your app">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <Field label="Name" htmlFor="acct-name">
              <input id="acct-name" className="gl-input" maxLength={32} required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field
              label="Website"
              htmlFor="acct-site"
              hint={partner.website ? <a href={partner.website} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">{siteLabel(partner.website)}</a> : "https://yourapp.com"}
            >
              <input id="acct-site" className="gl-input" inputMode="url" autoComplete="url" placeholder="https://" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </Field>
            <Field
              label="X profile"
              htmlFor="acct-x"
              hint={
                xBad ? (
                  <span className="text-danger">Not an X handle.</span>
                ) : partner.x ? (
                  <a href={xProfileUrl(partner.x)} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
                    x.com/{partner.x}
                  </a>
                ) : (
                  "@yourapp or x.com/yourapp"
                )
              }
            >
              <input
                id="acct-x"
                className="gl-input"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                placeholder="@yourapp"
                aria-invalid={xBad}
                value={x}
                onChange={(e) => setX(e.target.value)}
              />
            </Field>
          </div>
        </Card>

        {err && <Notice tone="danger">{err}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" disabled={busy !== null || name.trim().length < 2} aria-busy={busy === "save" || busy === "found"} className="btn btn-ink btn-lg">
            {(busy === "save" || busy === "found") && <Spinner />}
            {busy === "save" ? "Saving…" : busy === "found" ? "Looking for your logo…" : "Save changes"}
          </button>
          {note && (
            <span role="status" className="text-[13.5px] text-mute">
              {note}
            </span>
          )}
        </div>
        {partner.nameAwaitingApproval && (
          <p className="text-[12.5px] leading-relaxed text-mute">Gloam checks a new name before it shows in your links.</p>
        )}
      </form>
    </div>
  );
}
