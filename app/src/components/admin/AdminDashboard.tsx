"use client";

/**
 * /admin: sign-in, the metrics read, and the frame: a sidebar with the
 * sections in two groups (a drawer on a phone), and a calm page head with the
 * Mainnet/Testnet switch and when the figures were read. Each section lives in
 * ./tabs; the traction sections share one read of /api/admin/metrics, worked
 * out per side in ./side. Mainnet and the testnets are two separate views,
 * never mixed.
 */
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Logo, Mark } from "@/components/Logo";
import { SealedField } from "@/components/ui/SealedField";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ADMIN_REFRESH_MS, chainsOn, type Env, type MetricsPayload, type Tab } from "./data";
import { agoMs, fmtAge, fmtWhen } from "./format";
import { useSide } from "./side";
import { Loading, Notice, Segmented } from "./ui";
import { EventsTab } from "./tabs/Events";
import { NamesTab } from "./tabs/Names";
import { OverviewTab } from "./tabs/Overview";
import { PartnersTab } from "./tabs/Partners";
import { RelayTab } from "./tabs/Relay";
import { RevenueTab } from "./tabs/Revenue";
import { TestersTab } from "./tabs/Testers";
import { UpdatesTab } from "./tabs/Updates";
import { WalletsTab } from "./tabs/Wallets";

const ENV_KEY = "gloam.admin.env";
const SIDEBAR_KEY = "gloam.admin.sidebar";

/** The view to open: ?env= in the address, then the last one picked here, else mainnet. */
function readEnv(): Env {
  if (typeof window === "undefined") return "mainnet";
  const q = new URLSearchParams(window.location.search).get("env");
  if (q === "testnet" || q === "mainnet") return q;
  try {
    return window.localStorage.getItem(ENV_KEY) === "testnet" ? "testnet" : "mainnet";
  } catch {
    return "mainnet";
  }
}

const TABS: Tab[] = ["overview", "revenue", "relay", "users", "events", "partners", "testers", "updates", "names"];

/** The section to open: ?tab= in the address, else the overview. */
function readTab(): Tab {
  if (typeof window === "undefined") return "overview";
  const q = new URLSearchParams(window.location.search).get("tab");
  return TABS.includes(q as Tab) ? (q as Tab) : "overview";
}

/** The sidebar as it was left in this browser: open, or down to its icons. */
function readCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "collapsed";
  } catch {
    return false;
  }
}

/** Sections whose figures follow the mainnet/testnet switch. */
const SIDED: Tab[] = ["overview", "revenue", "relay", "users", "events", "partners"];

/** Sections that show the shared metrics read, and so its time and Refresh. */
const TRACTION: Tab[] = ["overview", "revenue", "relay", "users", "events"];

function tabTitle(t: Tab, isMain: boolean): string {
  return {
    overview: "Overview",
    revenue: isMain ? "Revenue" : "Fees",
    relay: "Bridge and swaps",
    users: "Wallets",
    events: "Product events",
    partners: "Partners",
    testers: "Testers",
    updates: "Email updates",
    names: "Names",
  }[t];
}

function tabLine(t: Tab, isMain: boolean): string {
  switch (t) {
    case "overview":
      return isMain ? "Money people moved on mainnet, what it earned and who used it." : "Activity from testing. None of it counts toward mainnet.";
    case "revenue":
      return isMain ? "Cash-out fees kept by the mainnet vaults, by day, source and asset." : "Testnet cash-out fees from testing. Not revenue.";
    case "relay":
      return "Money bridged in from other chains, and swaps of the gas coin.";
    case "users":
      return "Different wallets using Gloam, and the depositors read from the chain.";
    case "events":
      return "What the app records for visitors who accepted analytics. Never amounts or addresses.";
    case "partners":
      return "Every partner, what they brought in, and their link codes and addresses.";
    case "testers":
      return "Tester applications, paid spots and volunteers.";
    case "updates":
      return "People who asked for Gloam updates by email, and the updates sent to them.";
    case "names":
      return "Every Gloam name claimed, who holds it and what it paid.";
  }
}

/** The Overview's line on a wide screen, naming the chains; narrow screens get tabLine's short one. */
function overviewLineWide(isMain: boolean): string {
  return isMain
    ? `${chainsOn("mainnet")} mainnet: money people really moved, what it earned, and who used it.`
    : `${chainsOn("testnet")} testnets: activity from testing. None of it counts toward mainnet.`;
}

/** The sidebar's two groups. Bridge and swaps run on mainnet only. */
function navGroups(isMain: boolean): { title: string; tabs: Tab[] }[] {
  return [
    { title: "Traction", tabs: ["overview", "revenue", ...(isMain ? (["relay"] as Tab[]) : []), "users", "events"] },
    { title: "Operations", tabs: ["partners", "testers", "updates", "names"] },
  ];
}

function NavIcon({ name }: { name: Tab | "app" }) {
  const p = { stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden className="shrink-0">
      {name === "overview" && (
        <>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" {...p} />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" {...p} />
        </>
      )}
      {name === "revenue" && (
        <>
          <circle cx="12" cy="12" r="8" {...p} />
          <path d="M14.6 9.6c-.5-.9-1.5-1.4-2.6-1.4-1.5 0-2.6.8-2.6 1.9s1.1 1.6 2.6 1.9 2.6.8 2.6 1.9-1.1 1.9-2.6 1.9c-1.1 0-2.1-.5-2.6-1.4M12 6.6v1.6m0 7.6v1.6" {...p} />
        </>
      )}
      {name === "relay" && <path d="M4.5 9h14l-3.5-3.5M19.5 15h-14l3.5 3.5" {...p} />}
      {name === "users" && (
        <>
          <circle cx="9" cy="8.5" r="3" {...p} />
          <path d="M3.5 19c.7-3 2.9-5 5.5-5s4.8 2 5.5 5" {...p} />
          <circle cx="16.5" cy="9.5" r="2.5" {...p} />
          <path d="M16 14.1c2.3.2 4.1 1.9 4.6 4.9" {...p} />
        </>
      )}
      {name === "events" && <path d="M3.5 12h3.5l2-5.5 4 11 2-5.5h5.5" {...p} />}
      {name === "partners" && (
        <>
          <rect x="3.5" y="7.5" width="17" height="12" rx="2.5" {...p} />
          <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 12.5h17" {...p} />
        </>
      )}
      {name === "testers" && <path d="M9.5 4h5M10.5 4v5.2L5.6 17.8a1.6 1.6 0 0 0 1.4 2.4h10a1.6 1.6 0 0 0 1.4-2.4l-4.9-8.6V4M7.6 15h8.8" {...p} />}
      {name === "updates" && (
        <>
          <rect x="3.5" y="6" width="17" height="12.5" rx="2.5" {...p} />
          <path d="M4.5 7.5l7.5 5.5 7.5-5.5" {...p} />
        </>
      )}
      {name === "names" && (
        <>
          <circle cx="12" cy="12" r="3.2" {...p} />
          <path d="M15.2 12v1.2a2.4 2.4 0 0 0 4.8 0V12a8 8 0 1 0-3.2 6.4" {...p} />
        </>
      )}
      {name === "app" && <path d="M14 4.5h5.5V10M19.5 4.5l-8 8M18 14v4a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18V7a1.5 1.5 0 0 1 1.5-1.5h4" {...p} />}
    </svg>
  );
}

export function AdminDashboard() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [code, setCode] = useState("");
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<MetricsPayload | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTabState] = useState<Tab>(readTab);
  const [env, setEnvState] = useState<Env>(readEnv);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);

  /** Keeps a setting in the address (and the env in this browser) without a reload. */
  const setParam = (key: string, value: string | null) => {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  };

  /** Mainnet or testnet, kept in the address (?env=testnet) and in this browser. */
  const setEnv = useCallback((next: Env) => {
    setEnvState(next);
    try {
      window.localStorage.setItem(ENV_KEY, next);
    } catch {
      /* private window: the address still keeps it */
    }
    setParam("env", next === "testnet" ? "testnet" : null);
  }, []);

  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    setDrawer(false);
    setParam("tab", next === "overview" ? null : next);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, []);

  const toggleSidebar = useCallback(() => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(SIDEBAR_KEY, c ? "open" : "collapsed");
      } catch {
        /* storage off */
      }
      return !c;
    });
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/session", { credentials: "include" });
      if (res.status === 503) {
        setAuthed(false);
        setLoginErr("ADMIN_ACCESS_CODE is not set on the server.");
        return false;
      }
      if (res.status === 401) {
        setAuthed(false);
        return false;
      }
      if (!res.ok) {
        setAuthed(false);
        setLoginErr("Could not verify session.");
        return false;
      }
      setAuthed(true);
      return true;
    } catch {
      setAuthed(false);
      setLoginErr("Network error checking session.");
      return false;
    }
  }, []);

  const loadMetrics = useCallback(async (fresh = false) => {
    setLoadErr(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/metrics${fresh ? "?fresh=1" : ""}`, { credentials: "include" });
      if (res.status === 401) {
        setAuthed(false);
        setData(null);
        return;
      }
      // Session is valid if we got past 401, don't freeze on metrics failure
      setAuthed(true);
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        setLoadErr(json?.error ?? `Metrics failed (${res.status})`);
        return;
      }
      const json = (await res.json()) as MetricsPayload;
      setData(json);
    } catch (e) {
      // Keep dashboard shell if session was already true
      setLoadErr(e instanceof Error ? e.message : "Network error loading metrics");
      setAuthed((prev) => (prev === null ? false : prev));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const ok = await checkSession();
      if (ok) await loadMetrics();
    })();
  }, [checkSession, loadMetrics]);

  useEffect(() => {
    if (!authed) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadMetrics();
    }, ADMIN_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [authed, loadMetrics]);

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

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setLoginErr(null);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        credentials: "include",
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setLoginErr(json.error ?? "Login failed");
        setAuthed(false);
        return;
      }
      setCode("");
      setAuthed(true);
      await loadMetrics();
    } catch {
      setLoginErr("Network error");
      setAuthed(false);
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await fetch("/api/admin/logout", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    setDrawer(false);
    setAuthed(false);
    setData(null);
  }

  // Hooks must run every render (before any early return), React #310
  const side = useSide(data, env);

  if (authed === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3" role="status">
          <span className="livedot h-2 w-2 rounded-full bg-foreground/60" />
          <p className="text-[13px] text-mute">Checking your session</p>
        </div>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="flex min-h-dvh flex-col bg-background p-3 sm:p-4">
        <div className="gl-panel flex flex-1 flex-col">
          <SealedField />
          <header className="relative flex h-16 items-center justify-between px-5 sm:px-8">
            <Logo />
            <ThemeToggle />
          </header>

          <main className="relative flex flex-1 flex-col items-center justify-center px-2 py-12 sm:px-5">
            <div className="w-full max-w-[420px]">
              <div className="gl-glass p-2 shadow-pop">
                <div className="rounded-[12px] bg-panel p-6 sm:p-7">
                  <p className="t-eyebrow">Restricted</p>
                  <h1 className="t-display-m mt-2 text-foreground">Admin</h1>
                  <p className="mt-2 text-[14px] leading-relaxed text-mute">Figures, partners and the email list. Not public.</p>

                  <form onSubmit={onLogin} className="mt-7 space-y-4">
                    <label className="block">
                      <span className="text-[13px] text-mute">Access code</span>
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="••••••••••••"
                        className="gl-input mt-2"
                        required
                      />
                    </label>
                    {loginErr && (
                      <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger" role="alert">
                        {loginErr}
                      </p>
                    )}
                    <button type="submit" disabled={busy} className="btn btn-ink btn-lg btn-block">
                      {busy ? "Checking…" : "Sign in"}
                    </button>
                  </form>
                </div>
              </div>
              <p className="mt-5 text-center text-[12px] text-mute">
                The code is <code className="rounded-md bg-panel/70 px-1.5 py-0.5 text-foreground">ADMIN_ACCESS_CODE</code> on the server
              </p>
            </div>
          </main>
        </div>
      </div>
    );
  }

  const isMain = env === "mainnet";
  // Bridge and swaps run on mainnet only.
  const shown: Tab = !isMain && tab === "relay" ? "overview" : tab;
  const sided = SIDED.includes(shown);
  const traction = TRACTION.includes(shown);
  const groups = navGroups(isMain);
  const backend = data?.product?.backend;
  const oc = side.oc;

  const navItem = (id: Tab, slim: boolean) => {
    const on = shown === id;
    const label = tabTitle(id, isMain);
    return (
      <button
        key={id}
        type="button"
        aria-current={on ? "page" : undefined}
        title={slim ? label : undefined}
        aria-label={slim ? label : undefined}
        onClick={() => setTab(id)}
        className={`flex h-10 w-full items-center gap-3 rounded-xl text-left text-[14px] transition-colors ${slim ? "justify-center px-0" : "px-3"} ${
          on ? "bg-surface font-medium text-foreground" : "text-soft hover:bg-surface/70 hover:text-foreground"
        }`}
      >
        <NavIcon name={id} />
        {!slim && <span className="truncate">{label}</span>}
      </button>
    );
  };

  /** The sections, the way out to the app, and the account's foot: the sidebar's and the drawer's. */
  const navBody = (slim: boolean) => (
    <>
      <nav className="flex flex-col" aria-label="Admin sections">
        {groups.map((g, k) => (
          <div key={g.title} className={k > 0 ? "mt-4" : ""}>
            {slim ? (
              k > 0 && <div className="mx-2 mb-3 border-t border-line" aria-hidden />
            ) : (
              <p className="mb-1 px-3 text-[12px] text-faint">{g.title}</p>
            )}
            <div className="flex flex-col gap-0.5">{g.tabs.map((t) => navItem(t, slim))}</div>
          </div>
        ))}
      </nav>
      <div className="my-4 border-t border-line" aria-hidden />
      <Link
        href="/app"
        title={slim ? "Open the app" : undefined}
        aria-label={slim ? "Open the app" : undefined}
        className={`flex h-10 items-center gap-3 rounded-xl text-[14px] text-soft transition-colors hover:bg-surface/70 hover:text-foreground ${slim ? "justify-center" : "px-3"}`}
      >
        <NavIcon name="app" />
        {!slim && "Open the app"}
      </Link>
      <div className={`mt-auto flex border-t border-line pt-3 ${slim ? "flex-col items-center gap-2" : "items-center justify-between gap-2 px-1"}`}>
        {!slim && <span className="min-w-0 truncate text-[12.5px] text-mute">Signed in</span>}
        <span className={`flex items-center gap-1 ${slim ? "flex-col" : ""}`}>
          <ThemeToggle />
          <button type="button" onClick={() => void onLogout()} className={`btn btn-quiet btn-sm ${slim ? "px-2 text-[12px]" : ""}`}>
            Log out
          </button>
        </span>
      </div>
    </>
  );

  const brand = (slim: boolean, close?: ReactNode) => (
    <div className={`mb-6 flex items-center gap-2.5 ${slim ? "flex-col" : "pl-1"}`}>
      <Link href="/" aria-label="Gloam home" className="shrink-0 rounded-[10px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
        <Mark size={32} />
      </Link>
      {!slim && (
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-medium leading-tight text-foreground">Gloam</span>
          <span className="block text-[12px] text-mute">Admin</span>
        </span>
      )}
      {close}
    </div>
  );

  const readLine = loading ? "Reading…" : data?.generatedAt ? `Read ${agoMs(Date.parse(data.generatedAt))}` : "Not read yet";

  /** Mainnet or testnet: in the page head on a wide screen, in the drawer (full width, closing it) below that. */
  const envSwitch = (inDrawer: boolean) => (
    <Segmented<Env>
      label="Network"
      value={env}
      onChange={(next) => {
        setEnv(next);
        if (inDrawer) setDrawer(false);
      }}
      full={inDrawer}
      options={[
        { id: "mainnet", label: "Mainnet", dot: "bg-sealed" },
        { id: "testnet", label: "Testnet", dot: "bg-warn" },
      ]}
    />
  );

  return (
    <div className="gloam-app flex min-h-dvh flex-col bg-background text-foreground">
      {/* desktop: a sidebar the height of the page */}
      <aside
        className={`gl-sidebar fixed inset-y-0 left-0 z-40 flex-col overflow-y-auto border-r border-line bg-background px-3 pb-4 pt-4 transition-[width] duration-200 ${
          collapsed ? "w-[72px]" : "w-[248px]"
        }`}
        aria-label="Admin"
      >
        {brand(
          collapsed,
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
        )}
        {navBody(collapsed)}
      </aside>

      {/* phones and tablets: a top bar, and the sections in a drawer */}
      <header className="gl-mobilebar sticky top-0 z-40 border-b border-line bg-background/90 backdrop-blur-xl">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          <span className="flex min-w-0 items-center gap-2.5">
            <Mark size={28} />
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[14px] font-medium text-foreground">{tabTitle(shown, isMain)}</span>
              {sided ? (
                <span className="flex items-center gap-1.5 text-[12px] text-mute">
                  <span className={`h-1.5 w-1.5 rounded-full ${isMain ? "bg-sealed" : "bg-warn"}`} aria-hidden />
                  {isMain ? "Mainnet" : "Testnet"}
                </span>
              ) : (
                <span className="block text-[12px] text-mute">Admin</span>
              )}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setDrawer(true)}
            aria-label="Open the menu"
            aria-expanded={drawer}
            aria-controls="admin-drawer"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-foreground transition-colors hover:bg-surface"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
        </div>
      </header>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu" id="admin-drawer">
          <button type="button" aria-label="Close the menu" className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col overflow-y-auto border-r border-line bg-background px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 shadow-pop">
            {brand(
              false,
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
            )}
            {sided && (
              <div className="mb-5 px-1">
                <p className="mb-2 px-2 text-[12px] text-faint">Network</p>
                {envSwitch(true)}
              </div>
            )}
            {navBody(false)}
          </div>
        </div>
      )}

      <div className={`flex min-w-0 flex-1 flex-col transition-[padding] duration-200 ${collapsed ? "lg:pl-[72px]" : "lg:pl-[248px]"}`}>
        <main className="mx-auto w-full min-w-0 max-w-[1240px] flex-1 px-4 pb-16 pt-6 sm:px-8 sm:pt-9 lg:px-10">
          <div className="mb-7 flex flex-col gap-4 border-b border-line pb-6 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <h1 className="t-display-m text-foreground">{shown === "overview" && !isMain ? "Testnet overview" : tabTitle(shown, isMain)}</h1>
              <p className="mt-2 max-w-[62ch] text-[14px] leading-relaxed text-mute sm:text-[15px]">
                {shown === "overview" ? (
                  <>
                    <span className="hidden lg:inline">{overviewLineWide(isMain)}</span>
                    <span className="lg:hidden">{tabLine(shown, isMain)}</span>
                  </>
                ) : (
                  tabLine(shown, isMain)
                )}
              </p>
              {traction && (
                <div className="tnum mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-faint" role="status">
                  <span>{readLine}</span>
                  <span aria-hidden>·</span>
                  <button
                    type="button"
                    onClick={() => void loadMetrics(true)}
                    disabled={loading}
                    aria-busy={loading}
                    className="text-mute underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground disabled:opacity-60"
                  >
                    Refresh
                  </button>
                  {shown === "overview" && (
                    // its own line on a phone, kept to one line; beside the read time on a wider screen
                    <span className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                      <span aria-hidden className="hidden sm:inline">
                        ·
                      </span>
                      <span className="truncate">
                        Last activity {fmtWhen(side.agg?.lastActivity)} · Chain read {oc ? fmtAge(oc.ageSec) : "not yet"}
                        {oc && <span className="hidden sm:inline">, {oc.source === "fresh" ? "just now" : `cached in ${oc.source}`}</span>}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </div>
            {sided && <div className="hidden shrink-0 lg:block">{envSwitch(false)}</div>}
          </div>

          <div className="min-w-0 space-y-5">
            {sided && !isMain && <Notice tone="warn">Testnets. Everything here is from testing; switch to Mainnet for the mainnet figures.</Notice>}

            {loadErr && traction && (
              <Notice
                tone="danger"
                action={
                  <button type="button" onClick={() => void loadMetrics(true)} className="font-medium underline decoration-current/40 underline-offset-4 hover:decoration-current">
                    Try again
                  </button>
                }
              >
                {loadErr}
              </Notice>
            )}

            {traction && !data && !loadErr && <Loading label="Reading the chains. The first read after a deploy can take half a minute." />}

            {traction && side.ocError && <Notice tone="danger">On-chain: {side.ocError}</Notice>}

            {traction &&
              side.nets
                .filter((m) => m.error || m.catchingUp)
                .map((m) => (
                  <Notice key={m.key} tone={m.error ? "danger" : "warn"}>
                    {m.error
                      ? `${side.nameOf(m)}: the last read failed (${m.error}). Showing what was read before.`
                      : `${side.nameOf(m)}: still reading its history, up to block ${m.scannedTo} of ${m.latestBlock}. The next refresh continues.`}
                  </Notice>
                ))}

            {shown === "overview" && <OverviewTab side={side} go={setTab} />}
            {shown === "revenue" && <RevenueTab side={side} bridgeFeeBps={data?.revenueConfig?.bridgeFeeBps ?? null} />}
            {shown === "relay" && <RelayTab side={side} />}
            {shown === "users" && <WalletsTab side={side} />}
            {shown === "events" && <EventsTab side={side} />}
            {shown === "partners" && <PartnersTab tier={env} />}
            {shown === "testers" && <TestersTab />}
            {shown === "updates" && <UpdatesTab />}
            {shown === "names" && <NamesTab />}
          </div>

          <p className="tnum mt-10 border-t border-line pt-5 text-[12px] text-faint">
            {data?.generatedAt ? `Generated ${new Date(data.generatedAt).toLocaleString("en-US")}` : "Figures not read yet"}
            {backend ? `. Counts kept in ${backend === "redis" ? "Redis" : "memory"}, read every minute while this page is open.` : "."}
          </p>
        </main>
      </div>
    </div>
  );
}
