"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SealedField } from "@/components/ui/SealedField";
import { Spinner } from "@/components/ui/Spinner";
import { EMBEDDED_WALLETS } from "@/lib/embeddedWallet";
import { getActiveTurnkeyAccount, signOutEmbedded } from "@/lib/turnkeyBridge";
import {
  discoverWallets,
  portal,
  PortalError,
  signInWith,
  type KeyView,
  type LinkCodeView,
  type PartnerAccount,
  type Stats,
  type WalletChoice,
} from "./client";
import { KeysPanel } from "./KeysPanel";
import { LinksPanel } from "./LinksPanel";
import { Overview, TierSwitch } from "./Overview";
import { QuickstartPanel } from "./QuickstartPanel";
import { SettingsPanel } from "./SettingsPanel";
import { Field, Notice, shortAddr } from "./ui";

// Email sign-in goes through a Gloam wallet (Turnkey): the kit only loads when Gloam wallets are on.
const PartnerEmailSignIn = dynamic(() => import("./PartnerEmailSignIn"), { ssr: false });

/** `removed`: Gloam removed this wallet's last account; it can make a new one. */
type Session = { wallet: string; partner: PartnerAccount | null; removed?: { name: string; removedAt: number } | null };
type Tab = "overview" | "links" | "keys" | "settings" | "quickstart";

/** id, label, shorter label for phones, the page's one-line lead */
const TABS: [Tab, string, string, string][] = [
  ["overview", "Overview", "Overview", "What your key and links brought in. Nothing is charged yet; fees show what your setting would earn."],
  ["keys", "API keys", "Keys", "A key is how a payment becomes yours. Keep it on your server."],
  ["links", "Link codes", "Links", "Put a code in a pay or swap link, and what people do from it counts to you."],
  ["settings", "Fees and payouts", "Fees", "Set what each payment would earn you, and where it would be paid."],
  ["quickstart", "Quickstart", "Quickstart", "From a key to your first counted payment."],
];

function TabIcon({ tab }: { tab: Tab }) {
  const p = { stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
      {tab === "overview" && <path d="M4 19.5h16M7 16v-4m5 4V8m5 8v-6" {...p} />}
      {tab === "keys" && (
        <>
          <circle cx="8.5" cy="14.5" r="3.5" {...p} />
          <path d="M11 12l8-8m-3 3l2 2m-4.5.5l2 2" {...p} />
        </>
      )}
      {tab === "links" && <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" {...p} />}
      {tab === "settings" && <path d="M5 7h9m4 0h1M5 17h3m4 0h7M14 4.5v5M8 14.5v5" {...p} />}
      {tab === "quickstart" && <path d="M8 8l-4 4 4 4m8-8l4 4-4 4m-2.5-10l-3 12" {...p} />}
    </svg>
  );
}

/* ---------------------------------------------------------------- shells */

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background p-3 sm:p-4">
      <div className="gl-panel flex flex-1 flex-col">
        <SealedField />
        <header className="relative flex h-16 items-center justify-between px-4 sm:px-8">
          <span className="flex items-center gap-3">
            <Logo />
            <span className="text-[13px] text-mute">Partners</span>
          </span>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Link href="/partners" className="btn btn-quiet btn-sm">
              About the program
            </Link>
          </div>
        </header>
        <main className="relative flex flex-1 flex-col items-center justify-center px-1 py-10 sm:px-5">
          <div className="w-full max-w-[420px]">{children}</div>
        </main>
      </div>
    </div>
  );
}

function SignIn({ onSignedIn, initialError }: { onSignedIn: () => void; initialError: string | null }) {
  const [wallets, setWallets] = useState<WalletChoice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(initialError);
  /** Came from the landing page's Sign in with email (?with=email). */
  const [emailFirst, setEmailFirst] = useState(false);
  /** One "Use a browser wallet" button; with more than one wallet it opens this list. */
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    let live = true;
    void discoverWallets().then((w) => {
      if (live) setWallets(w);
    });
    const t = window.setTimeout(() => {
      if (live) setEmailFirst(new URLSearchParams(window.location.search).get("with") === "email");
    }, 0);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, []);

  /**
   * The card's wallet button, from inside the email sheet: one wallet signs in, more
   * open the list. Offered only once a browser wallet was found, so the sheet never
   * shows a wallet button that does nothing.
   */
  function pickBrowserWallet() {
    if (!wallets?.length || busy !== null) return;
    if (wallets.length === 1) void go(wallets[0]!);
    else setPicking(true);
  }

  async function go(w: WalletChoice) {
    setBusy(w.id);
    setErr(null);
    try {
      await signInWith(w.provider);
      onSignedIn();
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Sign-in did not work. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Centered>
      <div className="gl-glass p-2 shadow-pop">
        <div className="rounded-[12px] bg-panel p-6 sm:p-7">
          <p className="t-eyebrow">Partner portal</p>
          <h1 className="t-display-m mt-2 text-foreground">Sign in</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-mute">
            {EMBEDDED_WALLETS
              ? "With a wallet or your email. You sign a short message; it costs nothing and moves no money."
              : "With the wallet that will own your account. You sign a short message; it costs nothing and moves no money."}
          </p>
          <div className="mt-7 space-y-2">
            {wallets === null ? (
              <div className="h-12 rounded-full bg-surface motion-safe:animate-pulse" aria-busy="true" />
            ) : wallets.length === 0 ? (
              <Notice>
                {EMBEDDED_WALLETS
                  ? "No browser wallet found. Sign in with email instead."
                  : "No browser wallet found. Install one, such as MetaMask or Rabby, or open this page in your wallet's own browser."}
              </Notice>
            ) : !picking ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => (wallets.length === 1 ? void go(wallets[0]!) : setPicking(true))}
                aria-busy={busy !== null}
                className="btn btn-ink btn-lg btn-block"
              >
                {busy !== null && <Spinner />}
                {busy !== null ? "Check your wallet…" : "Use a browser wallet"}
              </button>
            ) : (
              <div className="overflow-hidden rounded-[14px] border border-line" role="group" aria-label="Pick a wallet">
                {wallets.map((w, i) => (
                  <button
                    key={w.id}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void go(w)}
                    className={`flex h-12 w-full items-center gap-3 px-4 text-left text-[14.5px] text-foreground transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none disabled:opacity-60 ${
                      i > 0 ? "border-t border-line" : ""
                    }`}
                  >
                    {w.icon ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={w.icon} alt="" width={20} height={20} className="h-5 w-5 rounded-[6px]" />
                    ) : (
                      <span className="h-5 w-5 rounded-[6px] bg-surface" aria-hidden />
                    )}
                    <span className="flex-1">{w.name}</span>
                    {busy === w.id && (
                      <span className="inline-flex items-center gap-2 text-[12.5px] text-mute">
                        <Spinner className="h-3 w-3" />
                        Check your wallet…
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {EMBEDDED_WALLETS && (
              <PartnerEmailSignIn
                onSignedIn={onSignedIn}
                onError={setErr}
                disabled={busy !== null}
                autoStart={emailFirst}
                onUseWallet={wallets?.length ? pickBrowserWallet : undefined}
              />
            )}
          </div>
          {err && (
            <div className="mt-4">
              <Notice tone="danger">{err}</Notice>
            </div>
          )}
        </div>
      </div>
      <p className="mt-5 text-center text-[12.5px] leading-relaxed text-mute">
        <Link href="/docs/partners" className="text-foreground underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
          How partners work
        </Link>
      </p>
    </Centered>
  );
}

function Onboard({
  wallet,
  removed,
  onDone,
  onSignOut,
}: {
  wallet: string;
  removed?: Session["removed"];
  onDone: (p: PartnerAccount) => void;
  onSignOut: () => void;
}) {
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await portal<{ partner: PartnerAccount }>("/account", { method: "PUT", body: { name, website } });
      onDone(r.partner);
    } catch (e) {
      setErr(e instanceof PortalError ? e.message : "Could not create the account. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Centered>
      <div className="gl-glass p-2 shadow-pop">
        <form onSubmit={submit} className="rounded-[12px] bg-panel p-6 sm:p-7">
          <p className="t-eyebrow tnum">Signed in as {shortAddr(wallet)}</p>
          <h1 className="t-display-m mt-2 text-foreground">Name your app</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-mute">It names your account. Keys and fees come next.</p>
          {removed && (
            <div className="mt-4">
              <Notice tone="warn">
                Gloam removed your partner account {removed.name} on {new Date(removed.removedAt).toLocaleDateString()}. Its keys and
                link codes no longer work. You can start a new account below.
              </Notice>
            </div>
          )}
          <div className="mt-6 space-y-4">
            <Field label="App name" htmlFor="ob-name">
              <input
                id="ob-name"
                className="gl-input"
                maxLength={32}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Acme Pay"
                autoFocus
              />
            </Field>
            <Field label="Website (optional)" htmlFor="ob-site">
              <input id="ob-site" className="gl-input" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" />
            </Field>
          </div>
          {err && (
            <div className="mt-4">
              <Notice tone="danger">{err}</Notice>
            </div>
          )}
          <button type="submit" disabled={busy || name.trim().length < 2} aria-busy={busy} className="btn btn-ink btn-lg btn-block mt-6">
            {busy && <Spinner />}
            {busy ? "Creating…" : "Create partner account"}
          </button>
          {!busy && name.trim().length < 2 && (
            <p className="mt-2 text-center text-[12.5px] text-mute">Name your app to create the account.</p>
          )}
          <button type="button" onClick={onSignOut} className="btn btn-quiet btn-sm btn-block mt-2">
            Use another wallet
          </button>
        </form>
      </div>
    </Centered>
  );
}

/* ---------------------------------------------------------------- dashboard */

function Dashboard({
  session,
  onSignOut,
  onPartner,
  onGone,
}: {
  session: Session & { partner: PartnerAccount };
  onSignOut: () => void;
  onPartner: (p: PartnerAccount) => void;
  /** The account is gone (an admin removed it): read the session again. */
  onGone: () => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [stats, setStats] = useState<Stats | null>(null);
  const [tier, setTier] = useState<"mainnet" | "testnet">("mainnet");
  // loading from the start, so the first paint shows the skeleton and not "Could not load"
  const [statsLoading, setStatsLoading] = useState(true);
  const [keys, setKeys] = useState<KeyView[] | null>(null);
  const [keyMeta, setKeyMeta] = useState({ maxActive: 10, liveKeys: false });
  const [codes, setCodes] = useState<LinkCodeView[] | null>(null);
  const [maxLiveCodes, setMaxLiveCodes] = useState(20);
  const [err, setErr] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const partner = session.partner;

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      setStats(await portal<Stats>(`/stats?tier=${tier}`));
      setErr(null);
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) return onSignOut();
      if (e instanceof PortalError && e.code === "no_account") return onGone();
      setErr(e instanceof PortalError ? e.message : "Could not load your figures.");
    } finally {
      setStatsLoading(false);
    }
  }, [onGone, onSignOut, tier]);

  const loadKeys = useCallback(async () => {
    try {
      const r = await portal<{ keys: KeyView[]; maxActive: number; liveKeys: boolean }>("/keys");
      setKeys(r.keys);
      setKeyMeta({ maxActive: r.maxActive, liveKeys: r.liveKeys });
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) return onSignOut();
      if (e instanceof PortalError && e.code === "no_account") return onGone();
      setErr(e instanceof PortalError ? e.message : "Could not load your keys.");
    }
  }, [onGone, onSignOut]);

  const loadCodes = useCallback(async () => {
    try {
      const r = await portal<{ codes: LinkCodeView[]; maxLive: number }>("/link-codes");
      setCodes(r.codes);
      setMaxLiveCodes(r.maxLive);
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) return onSignOut();
      if (e instanceof PortalError && e.code === "no_account") return onGone();
      setErr(e instanceof PortalError ? e.message : "Could not load your link codes.");
    }
  }, [onGone, onSignOut]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setOrigin(window.location.origin);
      try {
        const saved = window.sessionStorage.getItem("gloam.partners.tab");
        if (saved && TABS.some(([id]) => id === saved)) setTab(saved as Tab);
      } catch {
        /* storage off */
      }
      void loadStats();
      void loadKeys();
      void loadCodes();
    }, 0);
    // Tracked live: refresh the figures while the tab is visible.
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadStats();
    }, 20_000);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(id);
    };
  }, [loadStats, loadKeys, loadCodes]);

  function choose(t: Tab) {
    setTab(t);
    try {
      window.sessionStorage.setItem("gloam.partners.tab", t);
    } catch {
      /* storage off */
    }
  }

  const activeKeys = (keys ?? []).filter((k) => k.revokedAt === null).length;
  const current = TABS.find(([id]) => id === tab) ?? TABS[0]!;

  const nav = (size: "side" | "row") =>
    TABS.map(([id, label, short]) => {
      const on = tab === id;
      return size === "side" ? (
        <button
          key={id}
          type="button"
          aria-current={on ? "page" : undefined}
          onClick={() => choose(id)}
          className={`flex h-10 w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] transition-colors ${
            on ? "bg-surface font-medium text-foreground" : "text-mute hover:bg-surface/70 hover:text-foreground"
          }`}
        >
          <TabIcon tab={id} />
          {label}
        </button>
      ) : (
        <button
          key={id}
          type="button"
          aria-current={on ? "page" : undefined}
          onClick={() => choose(id)}
          className={`relative h-11 shrink-0 whitespace-nowrap px-3 text-[13.5px] transition-colors ${
            on ? "font-medium text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground" : "text-mute hover:text-foreground"
          }`}
        >
          {short}
        </button>
      );
    });

  return (
    <div className="gloam-app flex min-h-dvh flex-col bg-background text-foreground">
      {/* desktop: the app's own floating sidebar, so the portal reads as part of Gloam */}
      <aside className="gl-sidebar fixed bottom-3 left-3 top-3 z-40 w-[248px] flex-col rounded-[20px] border border-line bg-panel p-3 shadow-card" aria-label="Partner portal">
        <div className="flex items-center gap-2.5 px-2 pb-5 pt-2">
          <Logo size={24} />
          <span className="text-[13px] text-mute">Partners</span>
        </div>
        <div className="mx-1 rounded-[14px] bg-surface px-3 py-3">
          <p className="truncate text-[14px] font-medium text-foreground" title={partner.name}>
            {partner.name}
          </p>
          <p className="tnum mt-0.5 truncate text-[12.5px] text-mute" title={session.wallet}>
            {shortAddr(session.wallet)}
          </p>
        </div>
        <nav className="mt-4 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Portal sections">
          {nav("side")}
        </nav>
        <div className="flex flex-col gap-0.5 border-t border-line pt-3">
          <Link href="/docs/partners" className="flex h-10 items-center rounded-xl px-3 text-[14px] text-mute transition-colors hover:bg-surface/70 hover:text-foreground">
            API docs
          </Link>
          <div className="flex items-center justify-between px-1">
            <button type="button" onClick={onSignOut} className="btn btn-quiet btn-sm">
              Sign out
            </button>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      {/* phones and tablets: a top bar and the sections as a row under it */}
      <header className="gl-mobilebar sticky top-0 z-40 border-b border-line bg-background/90 backdrop-blur-xl">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          <span className="flex min-w-0 items-center gap-2.5">
            <Logo size={22} />
            <span className="truncate text-[13px] text-mute">{partner.name}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <ThemeToggle />
            <button type="button" onClick={onSignOut} className="btn btn-quiet btn-sm">
              Sign out
            </button>
          </span>
        </div>
        <nav className="-mb-px flex overflow-x-auto px-1" aria-label="Portal sections">
          {nav("row")}
        </nav>
      </header>

      <div className="flex flex-1 flex-col lg:pl-[272px]">
        <main className="mx-auto w-full max-w-[1080px] flex-1 px-4 pb-16 pt-6 sm:px-8 sm:pt-9">
          <div className="gl-pagehead mb-7 gap-4 sm:mb-9">
            <div className="min-w-0">
              <h1 className="t-display-m text-foreground">{current[1]}</h1>
              <p className="mt-2 max-w-[60ch] text-[15px] leading-relaxed text-mute">{current[3]}</p>
            </div>
            {tab === "overview" && (
              <div className="flex shrink-0 items-center gap-2">
                <TierSwitch
                  tier={tier}
                  onTier={(t) => {
                    // the other tier's figures are hidden until they load: show the skeleton, not an error
                    if (t !== tier) setStatsLoading(true);
                    setTier(t);
                  }}
                />
              </div>
            )}
          </div>

          {err && (
            <div className="mb-5">
              <Notice tone="danger">{err}</Notice>
            </div>
          )}

          <div className="min-w-0">
            {tab === "overview" && (
              <Overview
                stats={stats && stats.tier === tier ? stats : null}
                fees={partner.fees}
                activeKeys={activeKeys}
                keysLoaded={keys !== null}
                feesSet={partner.updatedAt !== partner.createdAt || partner.fees.privatePaymentCents + partner.fees.cashoutBps + partner.fees.depositBps > 0}
                loading={statsLoading}
                onQuickstart={() => choose("quickstart")}
                onKeys={() => choose("keys")}
                onFees={() => choose("settings")}
              />
            )}
            {tab === "links" && (
              <LinksPanel
                codes={codes}
                maxLive={maxLiveCodes}
                origin={origin}
                onChanged={() => void loadCodes()}
                approvedName={partner.approvedName ?? null}
                name={partner.name}
              />
            )}
            {tab === "keys" && <KeysPanel keys={keys} maxActive={keyMeta.maxActive} liveKeys={keyMeta.liveKeys} onChanged={() => void loadKeys()} />}
            {tab === "settings" && (
              <SettingsPanel
                partner={partner}
                onSaved={(p) => {
                  onPartner(p);
                  void loadStats();
                }}
              />
            )}
            {tab === "quickstart" && (
              <QuickstartPanel origin={origin} hasKey={activeKeys > 0} liveKeys={keyMeta.liveKeys} onKeys={() => choose("keys")} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- root */

export function PartnerDashboard() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSession(await portal<Session>("/session"));
    } catch (e) {
      if (e instanceof PortalError && e.status !== 401) setError(e.message);
      setSession(null);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const signOut = useCallback(async () => {
    await portal("/session", { method: "DELETE" }).catch(() => null);
    // signed in with email: end the Gloam wallet's session too, so the next person starts fresh
    const embedded = getActiveTurnkeyAccount();
    if (embedded && session && embedded.address.toLowerCase() === session.wallet.toLowerCase()) {
      await signOutEmbedded().catch(() => undefined);
    }
    setSession(null);
  }, [session]);

  if (session === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3" role="status">
          <span className="livedot h-2 w-2 rounded-full bg-foreground/60" />
          <p className="t-label">Checking your session</p>
        </div>
      </div>
    );
  }
  if (!session) return <SignIn onSignedIn={() => void load()} initialError={error} />;
  if (!session.partner) {
    return (
      <Onboard
        wallet={session.wallet}
        removed={session.removed}
        onSignOut={() => void signOut()}
        onDone={(p) => setSession({ wallet: session.wallet, partner: p })}
      />
    );
  }
  return (
    <Dashboard
      session={session as Session & { partner: PartnerAccount }}
      onSignOut={signOut}
      onPartner={(p) => setSession({ wallet: session.wallet, partner: p })}
      onGone={load}
    />
  );
}
