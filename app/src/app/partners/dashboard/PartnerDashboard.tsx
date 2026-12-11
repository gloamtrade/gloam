"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Logo } from "@/components/Logo";
import { PartnerMark } from "@/components/partners/PartnerMark";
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
import { Home } from "./Home";
import { KeysPanel } from "./KeysPanel";
import { LinksPanel } from "./LinksPanel";
import { findLogo, Profile, xLooksRight } from "./Profile";
import { Reports, TierSwitch } from "./Reports";
import { SettingsPanel } from "./SettingsPanel";
import { Field, Notice, shortAddr } from "./ui";

// Email sign-in goes through a Gloam wallet (Turnkey): the kit only loads when Gloam wallets are on.
const PartnerEmailSignIn = dynamic(() => import("./PartnerEmailSignIn"), { ssr: false });

/** `removed`: Gloam removed this wallet's last account; it can make a new one. */
type Session = { wallet: string; partner: PartnerAccount | null; removed?: { name: string; removedAt: number } | null };
type Page = "home" | "keys" | "reports" | "payouts" | "links" | "profile";

/** id, label, the page's one-line lead (Home has its own welcome) */
const PAGES: [Page, string, string][] = [
  ["home", "Home", ""],
  ["keys", "API keys", "A key is how a payment becomes yours. Keep it on your server."],
  ["reports", "Reports", "What your keys and links brought in, by day."],
  ["payouts", "Payouts", "Your fee, and the Gloam address where it arrives on each network."],
  ["links", "Links", "Put a code in a pay or swap link, and what people do from it counts to you."],
  ["profile", "Profile", "Your app's name, site and X profile, and the logo that comes from them."],
];

/** Where a page saved by the earlier portal (one long page with tabs) opens now. */
const OLD_TABS: Record<string, Page> = { overview: "home", quickstart: "home", settings: "payouts" };

function pageOf(raw: string | null | undefined): Page | null {
  if (!raw) return null;
  if (PAGES.some(([id]) => id === raw)) return raw as Page;
  return OLD_TABS[raw] ?? null;
}

const LINKS: { href: string; label: string; icon: "support" | "docs" | "terms" }[] = [
  { href: "/support", label: "Support", icon: "support" },
  { href: "/docs/partners", label: "Docs", icon: "docs" },
  { href: "/terms", label: "Terms", icon: "terms" },
];

function NavIcon({ name }: { name: Page | "support" | "docs" | "terms" }) {
  if (name === "profile") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
        <rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="9.5" cy="11" r="2.3" stroke="currentColor" strokeWidth="1.6" />
        <path d="M6.2 16.5c.6-1.6 1.8-2.5 3.3-2.5s2.7.9 3.3 2.5M14.5 10h3M14.5 13.5h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  const p = { stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
      {name === "home" && (
        <>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" {...p} />
        </>
      )}
      {name === "keys" && (
        <>
          <circle cx="8.5" cy="15.5" r="3.5" {...p} />
          <path d="M11 13l8-8m-3 3l2 2m-4.5.5l2 2" {...p} />
        </>
      )}
      {name === "reports" && <path d="M4.5 19.5h15M7.5 16v-4.5m4.5 4.5V7.5m4.5 8.5v-6" {...p} />}
      {name === "payouts" && (
        <>
          <rect x="3.5" y="6.5" width="17" height="12" rx="2.5" {...p} />
          <path d="M3.5 10.5h17M7 15h3" {...p} />
        </>
      )}
      {name === "links" && <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" {...p} />}
      {name === "support" && (
        <>
          <path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2" {...p} />
          <rect x="3.5" y="13.5" width="4" height="5.5" rx="1.5" {...p} />
          <rect x="16.5" y="13.5" width="4" height="5.5" rx="1.5" {...p} />
        </>
      )}
      {name === "docs" && <path d="M6 4.5h8.5L18 8v11.5H6zM14 4.5V8.5h4M9 12.5h6M9 15.5h4" {...p} />}
      {name === "terms" && <path d="M6.5 4.5h11v15h-11zM9.5 8.5h5M9.5 11.5h5M9.5 14.5h3" {...p} />}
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
  const [x, setX] = useState("");
  /** "logo": the account is made, and its logo is being looked for on its X and site. */
  const [busy, setBusy] = useState<false | "create" | "logo">(false);
  const [err, setErr] = useState<string | null>(null);
  const xBad = !xLooksRight(x);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (xBad) return setErr("That is not an X handle. Use letters, digits and _, up to 15, like @yourapp.");
    setBusy("create");
    setErr(null);
    try {
      const r = await portal<{ partner: PartnerAccount }>("/account", { method: "PUT", body: { name, website, x } });
      let partner = r.partner;
      if (partner.website || partner.x) {
        setBusy("logo");
        partner = (await findLogo())?.partner ?? partner;
      }
      onDone(partner);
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
          <p className="mt-2 text-[14px] leading-relaxed text-mute">Your logo comes from your X profile or site. Keys and fees come next.</p>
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
            <Field label="Website" htmlFor="ob-site">
              <input
                id="ob-site"
                className="gl-input"
                inputMode="url"
                autoComplete="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://yourapp.com"
              />
            </Field>
            <Field label="X profile" htmlFor="ob-x" hint={xBad ? <span className="text-danger">Not an X handle.</span> : undefined}>
              <input
                id="ob-x"
                className="gl-input"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                aria-invalid={xBad}
                value={x}
                onChange={(e) => setX(e.target.value)}
                placeholder="@yourapp"
              />
            </Field>
          </div>
          {err && (
            <div className="mt-4">
              <Notice tone="danger">{err}</Notice>
            </div>
          )}
          <button type="submit" disabled={busy !== false || name.trim().length < 2} aria-busy={busy !== false} className="btn btn-ink btn-lg btn-block mt-6">
            {busy && <Spinner />}
            {busy === "create" ? "Creating…" : busy === "logo" ? "Finding your logo…" : "Create partner account"}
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
  const [page, setPage] = useState<Page>("home");
  const [stats, setStats] = useState<Stats | null>(null);
  // loading from the start, so the first paint shows the skeleton and not "Could not load"
  const [statsLoading, setStatsLoading] = useState(true);
  const [tier, setTier] = useState<"mainnet" | "testnet">("mainnet");
  const [keys, setKeys] = useState<KeyView[] | null>(null);
  const [keyMeta, setKeyMeta] = useState({ maxActive: 10, liveKeys: false });
  const [codes, setCodes] = useState<LinkCodeView[] | null>(null);
  const [maxLiveCodes, setMaxLiveCodes] = useState(20);
  const [err, setErr] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const partner = session.partner;

  // Home's figures are mainnet's; Reports reads either tier on its own.
  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      setStats(await portal<Stats>("/stats?tier=mainnet"));
      setErr(null);
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) return onSignOut();
      if (e instanceof PortalError && e.code === "no_account") return onGone();
      setErr(e instanceof PortalError ? e.message : "Could not load your figures.");
    } finally {
      setStatsLoading(false);
    }
  }, [onGone, onSignOut]);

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
        // a page in the address (#reports) first, then the one open last in this tab
        const saved = pageOf(window.location.hash.slice(1)) ?? pageOf(window.sessionStorage.getItem("gloam.partners.tab"));
        if (saved) setPage(saved);
        setCollapsed(window.localStorage.getItem("gloam.partners.sidebar") === "collapsed");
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

  // a page named in the address after load (a link to #reports, back and forward)
  useEffect(() => {
    const onHash = () => {
      const p = pageOf(window.location.hash.slice(1));
      if (p) setPage(p);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // the drawer closes with Escape, and the page under it stays put
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [drawer]);

  function choose(p: Page) {
    setPage(p);
    setDrawer(false);
    try {
      window.sessionStorage.setItem("gloam.partners.tab", p);
      window.history.replaceState(null, "", p === "home" ? window.location.pathname + window.location.search : `#${p}`);
    } catch {
      /* storage off */
    }
    window.scrollTo({ top: 0 });
  }

  function toggleSidebar() {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem("gloam.partners.sidebar", c ? "open" : "collapsed");
      } catch {
        /* storage off */
      }
      return !c;
    });
  }

  const activeKeys = (keys ?? []).filter((k) => k.revokedAt === null).length;
  const current = PAGES.find(([id]) => id === page) ?? PAGES[0]!;

  const navItem = (id: Page, label: string, slim: boolean) => {
    const on = page === id;
    return (
      <button
        key={id}
        type="button"
        aria-current={on ? "page" : undefined}
        title={slim ? label : undefined}
        aria-label={slim ? label : undefined}
        onClick={() => choose(id)}
        className={`flex h-10 w-full items-center gap-3 rounded-xl text-left text-[14px] transition-colors ${slim ? "justify-center px-0" : "px-3"} ${
          on ? "bg-surface font-medium text-foreground" : "text-soft hover:bg-surface/70 hover:text-foreground"
        }`}
      >
        <NavIcon name={id} />
        {!slim && label}
      </button>
    );
  };

  const outLink = (l: (typeof LINKS)[number], slim: boolean) => (
    <Link
      key={l.href}
      href={l.href}
      title={slim ? l.label : undefined}
      aria-label={slim ? l.label : undefined}
      className={`flex h-10 items-center gap-3 rounded-xl text-[14px] text-soft transition-colors hover:bg-surface/70 hover:text-foreground ${slim ? "justify-center" : "px-3"}`}
    >
      <NavIcon name={l.icon} />
      {!slim && l.label}
    </Link>
  );

  /** The sections, the links out, and the account's foot: the sidebar's and the drawer's. */
  const navBody = (slim: boolean) => (
    <>
      <nav className="flex flex-col gap-0.5" aria-label="Portal pages">
        {navItem("home", "Home", slim)}
        <div className="my-2 border-t border-line" aria-hidden />
        {PAGES.slice(1).map(([id, label]) => navItem(id, label, slim))}
      </nav>
      <div className="my-3 border-t border-line" aria-hidden />
      <div className="flex flex-col gap-0.5">{LINKS.map((l) => outLink(l, slim))}</div>
      <div className={`mt-auto flex border-t border-line pt-3 ${slim ? "flex-col items-center gap-2" : "items-center justify-between gap-2 px-1"}`}>
        {!slim && (
          <span className="tnum min-w-0 truncate text-[12.5px] text-mute" title={session.wallet}>
            {shortAddr(session.wallet)}
          </span>
        )}
        <span className={`flex items-center gap-1 ${slim ? "flex-col" : ""}`}>
          <ThemeToggle />
          <button type="button" onClick={onSignOut} className={`btn btn-quiet btn-sm ${slim ? "px-2 text-[12px]" : ""}`}>
            Sign out
          </button>
        </span>
      </div>
    </>
  );

  return (
    <div className="gloam-app flex min-h-dvh flex-col bg-background text-foreground">
      {/* desktop: a sidebar the height of the page, with the account on top */}
      <aside
        className={`gl-sidebar fixed inset-y-0 left-0 z-40 flex-col border-r border-line bg-background px-3 pb-4 pt-4 transition-[width] duration-200 ${
          collapsed ? "w-[72px]" : "w-[252px]"
        }`}
        aria-label="Partner portal"
      >
        <div className={`mb-5 flex items-center gap-2.5 ${collapsed ? "flex-col" : "pl-1"}`}>
          <PartnerMark name={partner.name} src={partner.logo?.url} />
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14.5px] font-medium text-foreground" title={partner.name}>
                {partner.name}
              </span>
              <span className="block text-[12px] text-mute">Gloam partner</span>
            </span>
          )}
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Open the sidebar" : "Collapse the sidebar"}
            aria-expanded={!collapsed}
            title={collapsed ? "Open the sidebar" : "Collapse the sidebar"}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-mute transition-colors hover:bg-surface hover:text-foreground"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
              <path d="M9.5 4.5v15" />
            </svg>
          </button>
        </div>
        {navBody(collapsed)}
      </aside>

      {/* phones and tablets: a top bar, and the pages in a drawer */}
      <header className="gl-mobilebar sticky top-0 z-40 border-b border-line bg-background/90 backdrop-blur-xl">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          <span className="flex min-w-0 items-center gap-2.5">
            <PartnerMark name={partner.name} src={partner.logo?.url} size={28} />
            <span className="truncate text-[14px] font-medium text-foreground">{partner.name}</span>
          </span>
          <button
            type="button"
            onClick={() => setDrawer(true)}
            aria-label="Open the menu"
            aria-expanded={drawer}
            aria-controls="portal-drawer"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-foreground transition-colors hover:bg-surface"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
        </div>
      </header>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu" id="portal-drawer">
          <button type="button" aria-label="Close the menu" className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col border-r border-line bg-background px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 shadow-pop">
            <div className="mb-5 flex items-center gap-2.5 pl-1">
              <PartnerMark name={partner.name} src={partner.logo?.url} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14.5px] font-medium text-foreground">{partner.name}</span>
                <span className="block text-[12px] text-mute">Gloam partner</span>
              </span>
              <button
                type="button"
                onClick={() => setDrawer(false)}
                aria-label="Close the menu"
                autoFocus
                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-mute transition-colors hover:bg-surface hover:text-foreground"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            {navBody(false)}
          </div>
        </div>
      )}

      <div className={`flex flex-1 flex-col transition-[padding] duration-200 ${collapsed ? "lg:pl-[72px]" : "lg:pl-[252px]"}`}>
        <main className="mx-auto w-full max-w-[1180px] flex-1 px-4 pb-16 pt-6 sm:px-8 sm:pt-9 lg:px-10">
          {page !== "home" && (
            <div className="gl-pagehead mb-7 gap-4 border-b border-line pb-6 sm:mb-8">
              <div className="min-w-0">
                <h1 className="t-display-m text-foreground">{current[1]}</h1>
                <p className="mt-2 max-w-[60ch] text-[15px] leading-relaxed text-mute">{current[2]}</p>
              </div>
              {page === "reports" && (
                <div className="flex shrink-0 items-center gap-2">
                  <TierSwitch tier={tier} onTier={setTier} />
                </div>
              )}
            </div>
          )}

          {err && (
            <div className="mb-5">
              <Notice tone="danger">{err}</Notice>
            </div>
          )}

          <div className="min-w-0">
            {page === "home" && (
              <Home
                partner={partner}
                wallet={session.wallet}
                stats={stats}
                statsLoading={statsLoading}
                activeKeys={activeKeys}
                maxKeys={keyMeta.maxActive}
                keysLoaded={keys !== null}
                liveKeys={keyMeta.liveKeys}
                codes={codes}
                origin={origin}
                onReports={() => choose("reports")}
                onKeys={() => choose("keys")}
                onPayouts={() => choose("payouts")}
                onProfile={() => choose("profile")}
                onLinks={() => choose("links")}
              />
            )}
            {page === "reports" && <Reports tier={tier} onSignedOut={onSignOut} onGone={onGone} />}
            {page === "links" && (
              <LinksPanel
                codes={codes}
                maxLive={maxLiveCodes}
                origin={origin}
                onChanged={() => void loadCodes()}
                approvedName={partner.approvedName ?? null}
                name={partner.name}
              />
            )}
            {page === "keys" && <KeysPanel keys={keys} maxActive={keyMeta.maxActive} liveKeys={keyMeta.liveKeys} onChanged={() => void loadKeys()} />}
            {page === "profile" && <Profile partner={partner} onSaved={onPartner} />}
            {page === "payouts" && (
              <SettingsPanel
                partner={partner}
                onSaved={(p) => {
                  onPartner(p);
                  void loadStats();
                }}
              />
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
