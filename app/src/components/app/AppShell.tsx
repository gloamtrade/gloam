"use client";

import { IntentLink } from "@/components/IntentLink";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Suspense, useEffect, useState } from "react";
import { Logo } from "@/components/Logo";
import { WalletMenu } from "./WalletMenu";
import { AutoSwitchNetwork } from "./AutoSwitchNetwork";
import { PasskeyGate } from "./PasskeyGate";
import { NetworkSelector } from "./NetworkSelector";
import { useNetwork } from "./NetworkProvider";
import { FeeRiseNotice } from "./FeeRiseNotice";
import { ReceivedNotice } from "./ReceivedNotice";
import { TestFundsNotice } from "./TestFundsNotice";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { VaultTopLink, VaultTopLinkStatic, navActiveFill, type VaultTopId } from "./VaultNavGroup";
import { FRESH_WALLET_PATH } from "@/lib/gasStation";
import { SOLANA_RINGS_NETWORK } from "@/lib/solanaRings/config";
import { STARKNET_NETWORK } from "@/lib/starknetPrivacy/config";

type NavItem = {
  href: string;
  label: string;
  icon: ReactNode;
  exact?: boolean;
  robinhoodOnly?: boolean;
  /** Not on Solana yet: left out while Solana is the network picked. */
  evmOnly?: boolean;
  /** A Vault action as a place of its own, shown where the network has it (VaultTopLink). */
  vaultAction?: VaultTopId;
  /** Which group of the nav it sits in: Home, the money moves, the work, then the tools. */
  section: NavSection;
  /** One of the phone tab bar's few places (the rest are in the menu). */
  tab?: boolean;
};

type NavSection = "home" | "money" | "work" | "tools";

/**
 * Where people go next from any app page: Home, and Pay (the Vault, which Pay,
 * Receive and Cash out all open). The nav fetches a page on touch or hover
 * (IntentLink); these two are fetched once the page is loaded and idle as well,
 * so the first tap on them is instant. Skipped when the browser asks to save data
 * or the connection is 2G.
 */
const LIKELY_NEXT = ["/app", "/app/vault?tab=move"];

function whenIdle(fn: () => void): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let idle: number | undefined;
  let timer: number | undefined;
  const start = () => {
    if (w.requestIdleCallback) idle = w.requestIdleCallback(fn, { timeout: 5000 });
    else timer = window.setTimeout(fn, 2000);
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
  return () => {
    window.removeEventListener("load", start);
    if (idle !== undefined) w.cancelIdleCallback?.(idle);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

function savingData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(c?.saveData) || /(^|-)2g$/.test(c?.effectiveType ?? "");
}

const SECTIONS: readonly NavSection[] = ["home", "money", "work", "tools"];

const ic = "h-[18px] w-[18px] shrink-0";

/** The footer's links: a 40px tap target on a phone, plain text from a tablet up. */
const FOOT_LINK = "inline-flex min-h-10 items-center hover:text-foreground sm:min-h-0";

const nav: NavItem[] = [
  {
    href: "/app",
    label: "Home",
    exact: true,
    section: "home",
    tab: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <rect x="3.75" y="3.75" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <rect x="13.25" y="3.75" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <rect x="3.75" y="13.25" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <rect x="13.25" y="13.25" width="7" height="7" rx="2" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=move",
    label: "Pay",
    vaultAction: "pay",
    section: "money",
    tab: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M7 17L17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=move&mode=receive",
    label: "Receive",
    vaultAction: "receive",
    section: "money",
    tab: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M17 7L7 17M15 17H7V9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=shield",
    label: "Add funds",
    vaultAction: "shield",
    section: "money",
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M12 5.5v13M5.5 12h13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=move&mode=cashout",
    label: "Cash out",
    vaultAction: "cashout",
    section: "money",
    tab: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M12 4.5v10m0 0l-4-4m4 4l4-4M5 19.25h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=swap",
    label: "Swap",
    section: "tools",
    vaultAction: "swap",
    evmOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M5 8.5h13.5l-3.25-3.25M19 15.5H5.5l3.25 3.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/markets",
    label: "Markets",
    section: "tools",
    robinhoodOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M4 17l4.5-5 3.5 3 7-8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M15 7h4v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=trade",
    label: "Trade",
    section: "tools",
    vaultAction: "trade",
    evmOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <rect x="5.75" y="7.25" width="4.5" height="9.5" rx="1.25" stroke="currentColor" strokeWidth="1.5" />
        <rect x="13.75" y="8.75" width="4.5" height="9.5" rx="1.25" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 4.75v2.5M8 16.75v2.5M16 5.25v3.5M16 18.25v1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    href: "/app/payroll",
    label: "Payroll",
    section: "work",
    tab: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <circle cx="9" cy="8.25" r="3.25" stroke="currentColor" strokeWidth="1.5" />
        <path d="M3.5 19.25c.6-3 2.8-4.75 5.5-4.75s4.9 1.75 5.5 4.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M16 6.5h4.5M16 10h4.5M17.5 13.5h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    href: "/app/disclose",
    label: "Prove",
    section: "work",
    evmOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M12 3.5l7 3v5.25c0 4.1-2.9 7.6-7 8.75-4.1-1.15-7-4.65-7-8.75V6.5l7-3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M9 12.25l2.1 2.1L15.25 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    href: "/app/vault?tab=topups",
    label: "Agents",
    section: "tools",
    vaultAction: "topups",
    evmOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <rect x="4.75" y="8.25" width="14.5" height="11" rx="3.25" stroke="currentColor" strokeWidth="1.5" />
        <path d="M12 8.25V5.75" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="4.75" r="1" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="9.25" cy="13.75" r="1.1" fill="currentColor" />
        <circle cx="14.75" cy="13.75" r="1.1" fill="currentColor" />
      </svg>
    ),
  },
  {
    href: FRESH_WALLET_PATH,
    label: "Fresh wallet",
    section: "tools",
    vaultAction: "fresh-wallet",
    evmOnly: true,
    icon: (
      <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
        <rect x="3.75" y="6.25" width="16.5" height="12.5" rx="3" stroke="currentColor" strokeWidth="1.5" />
        <path d="M3.75 9.75h16.5M15.5 14h1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
];

const settingsIcon = (
  <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
    <circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M12 3.75v2M12 18.25v2M20.25 12h-2M5.75 12h-2M17.83 6.17l-1.41 1.41M7.58 16.42l-1.41 1.41M17.83 17.83l-1.41-1.41M7.58 7.58L6.17 6.17"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);
const docsIcon = (
  <svg className={ic} viewBox="0 0 24 24" fill="none" aria-hidden>
    <path d="M5.75 4.75h9.5l3 3v11.5a1 1 0 0 1-1 1H5.75a1 1 0 0 1-1-1V5.75a1 1 0 0 1 1-1z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8.5 11h7M8.5 14.5h7M8.5 8h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

function isActive(pathname: string, href: string, exact?: boolean) {
  if (exact) return pathname === href;
  const pathOnly = href.split("?")[0] ?? href;
  return pathname === pathOnly || pathname.startsWith(`${pathOnly}/`);
}

function NavLink({
  item,
  active,
  onClick,
  size = "desktop",
}: {
  item: { href: string; label: string; icon: ReactNode };
  active: boolean;
  onClick?: () => void;
  size?: "desktop" | "sheet";
}) {
  return (
    <IntentLink
      href={item.href}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors ${
        active
          ? `${navActiveFill(size)} font-medium text-foreground`
          : "text-mute hover:bg-surface/70 hover:text-foreground"
      }`}
    >
      {item.icon}
      {item.label}
    </IntentLink>
  );
}

/**
 * The product nav, shared by the sidebar and the phone sheet, in groups by
 * what you came to do: Home; Pay, Receive, Add funds and Cash out; Payroll and
 * Prove; then the tools. A hairline sets each group apart, and a group with
 * nothing on this network folds away with its line.
 */
function ProductNav({
  items,
  pathname,
  size,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  size: "desktop" | "sheet";
  onNavigate?: () => void;
}) {
  return (
    <>
      {SECTIONS.map((section) => {
        const list = items.filter((item) => item.section === section);
        if (list.length === 0) return null;
        return (
          <div
            key={section}
            role="group"
            aria-label={section === "home" ? undefined : SECTION_NAME[section]}
            className="flex flex-col gap-0.5 empty:hidden [&:not(:first-child)]:mt-2 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-line [&:not(:first-child)]:pt-2"
          >
            {list.map((item) =>
              item.vaultAction ? (
                <Suspense key={item.href} fallback={<VaultTopLinkStatic id={item.vaultAction} label={item.label} icon={item.icon} size={size} />}>
                  <VaultTopLink id={item.vaultAction} label={item.label} icon={item.icon} size={size} onNavigate={onNavigate} />
                </Suspense>
              ) : (
                <NavLink
                  key={item.href}
                  item={item}
                  active={isActive(pathname, item.href, item.exact)}
                  onClick={onNavigate}
                  size={size}
                />
              )
            )}
          </div>
        );
      })}
    </>
  );
}

const SECTION_NAME: Record<NavSection, string> = {
  home: "Home",
  money: "Money",
  work: "Work",
  tools: "Tools",
};

/**
 * Phones and tablets: the places used most as a tab bar along the bottom, in
 * reach of a thumb and always in view: Home, Pay, Receive, Cash out and
 * Payroll. The menu at the top keeps the rest (Add funds, Prove, the tools,
 * Settings, Docs and the network).
 */
function TabBar({ items, pathname }: { items: NavItem[]; pathname: string }) {
  return (
    <nav aria-label="App tabs" className="gl-tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-background/92 backdrop-blur-xl">
      <ul className="mx-auto flex max-w-[640px] items-stretch justify-around px-2">
        {items.map((item) => {
          if (item.vaultAction) {
            return (
              <li key={item.href} className="min-w-0 flex-1 empty:hidden">
                <Suspense fallback={<VaultTopLinkStatic id={item.vaultAction} label={item.label} icon={item.icon} look="tab" />}>
                  <VaultTopLink id={item.vaultAction} label={item.label} icon={item.icon} look="tab" />
                </Suspense>
              </li>
            );
          }
          const active = isActive(pathname, item.href, item.exact);
          return (
            <li key={item.href} className="min-w-0 flex-1">
              <IntentLink
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex h-14 flex-col items-center justify-center gap-1 rounded-xl text-[11px] leading-none transition-colors ${
                  active ? "font-medium text-foreground" : "text-mute hover:text-foreground"
                }`}
              >
                {item.icon}
                <span className="max-w-full truncate">{item.label}</span>
              </IntentLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The app frame: a floating sidebar on desktop (the app.zama.org pattern), a
 * slim top bar with a sheet on mobile, and a calm page header.
 */
export function AppShell({
  children,
  title,
  subtitle,
  subtitleTempo,
  subtitleSolana,
  subtitleStarknet,
  actions,
  actionsSolana,
  placeholder = false,
}: {
  children: ReactNode;
  title: string;
  subtitle?: string;
  /** Optional Tempo-specific subtitle, so the payments framing leads there. */
  subtitleTempo?: string;
  /** Optional subtitle while Solana is the network picked, where the EVM one would not hold. */
  subtitleSolana?: string;
  /** Optional subtitle while Starknet is the network picked. */
  subtitleStarknet?: string;
  /** Optional controls shown at the right of the page header. */
  actions?: ReactNode;
  /** The controls on Solana; left unset, an EVM page's controls are not shown there. */
  actionsSolana?: ReactNode;
  /** A stand-in shown while the page itself loads (app/app/vault/loading): not counted as a view. */
  placeholder?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { network, settled: networkSettled, solana, starknet } = useNetwork();
  // Solana and Starknet are not EVM networks: the EVM side's sections, controls and notices step aside.
  const offEvm = solana || starknet;
  const [open, setOpen] = useState(false);

  // Tokenized-stock Markets only exists on Robinhood Chain testnet. On Tempo
  // and on the mainnets the product is private payments, so it drops out. It
  // waits for this browser's network, so a mainnet visitor never sees it flash.
  // On Solana (picked in the network menu), the sections Solana doesn't have
  // yet drop out the same way.
  const isTempo = network.family === "tempo";
  const navItems = nav.filter(
    (item) => !(item.robinhoodOnly && (!networkSettled || !network.stocks || offEvm)) && !(item.evmOnly && offEvm)
  );
  const shownSubtitle = solana
    ? (subtitleSolana ?? subtitle)
    : starknet
      ? (subtitleStarknet ?? subtitle)
      : isTempo && subtitleTempo
        ? subtitleTempo
        : subtitle;
  const shownActions = solana ? actionsSolana : starknet ? undefined : actions;

  useEffect(() => {
    if (placeholder) return;
    void import("@/lib/track").then(({ track }) => {
      track("app_view", { title: title.slice(0, 40) });
    });
  }, [pathname, title, placeholder]);

  useEffect(() => {
    if (placeholder || savingData()) return;
    return whenIdle(() => {
      for (const href of LIKELY_NEXT) if (href.split("?")[0] !== pathname) router.prefetch(href);
    });
  }, [pathname, placeholder, router]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.body.style.overflow = "hidden";
    // the cookie notice steps aside while the menu is open, so it never sits on the menu's last links
    document.documentElement.classList.add("gl-menu-open");
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      document.documentElement.classList.remove("gl-menu-open");
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    // flex-1 in the body's column: on a short page the frame still fills the
    // window, so the footer sits at its foot (above the phone's tab bar), and
    // on a long one it follows the content as before.
    <div className="gloam-app relative flex min-h-full flex-1 flex-col bg-background">
      <PasskeyGate />
      <AutoSwitchNetwork />

      {/* desktop sidebar */}
      <aside
        className="gl-sidebar fixed bottom-3 left-3 top-3 z-40 w-[248px] flex-col rounded-[20px] border border-line bg-panel p-3 shadow-card"
        aria-label="App"
      >
        <div className="flex items-center justify-between px-2 pb-5 pt-2">
          <Logo size={24} />
        </div>
        <NetworkSelector />
        <nav className="-mx-1 mt-4 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-3" aria-label="Product">
          <ProductNav items={navItems} pathname={pathname} size="desktop" />
        </nav>
        <div className="flex flex-col gap-0.5">
          <NavLink
            item={{ href: "/app/settings", label: "Settings", icon: settingsIcon }}
            active={isActive(pathname, "/app/settings")}
          />
          <NavLink
            item={{ href: "/docs", label: "Docs", icon: docsIcon }}
            active={false}
          />
          <div className="mt-2 border-t border-line pt-3">
            <WalletMenu />
          </div>
        </div>
      </aside>

      {/* mobile top bar */}
      <header className="gl-mobilebar sticky top-0 z-40 border-b border-line bg-background/90 backdrop-blur-xl">
        <div className="flex h-14 items-center justify-between gap-2 px-4">
          {/* Under 360px wide the mark alone, so the wallet and menu still fit on one line. */}
          <Logo size={22} className="shrink-0 max-[359px]:[&>span]:hidden" />
          <div className="flex min-w-0 items-center gap-1.5">
            <WalletMenu />
            <button
              type="button"
              className="grid h-10 w-10 place-items-center rounded-full text-foreground transition-colors hover:bg-surface"
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                {open ? (
                  <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                ) : (
                  <path d="M4 8h16M4 16h16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                )}
              </svg>
            </button>
          </div>
        </div>
        {open && (
          <div className="h-[calc(100dvh-3.5rem)] overflow-y-auto border-t border-line bg-background px-4 pb-8 pt-4">
            <NetworkSelector />
            <nav className="mt-4 flex flex-col gap-0.5" aria-label="Product mobile">
              <ProductNav items={navItems} pathname={pathname} size="sheet" onNavigate={() => setOpen(false)} />
              <div className="mt-2 border-t border-line pt-2" />
              <NavLink
                item={{ href: "/app/settings", label: "Settings", icon: settingsIcon }}
                active={isActive(pathname, "/app/settings")}
                onClick={() => setOpen(false)}
                size="sheet"
              />
              <NavLink
                item={{ href: "/docs", label: "Docs", icon: docsIcon }}
                active={false}
                onClick={() => setOpen(false)}
              />
            </nav>
            <IntentLink
              href="/"
              onClick={() => setOpen(false)}
              className="mt-5 block text-[14px] text-mute hover:text-foreground"
            >
              Back to gloam.trade
            </IntentLink>
          </div>
        )}
      </header>

      {/* The phone tab bar keeps the places used most; the rest are in the menu. */}
      <TabBar items={navItems.filter((item) => item.tab)} pathname={pathname} />

      <div className="gl-tabbar-space flex flex-1 flex-col lg:pl-[272px]">
        <main className="mx-auto w-full max-w-[1120px] flex-1 px-4 pb-16 pt-5 sm:px-8 sm:pt-7">
          {/* the EVM side's notices: not while Solana or Starknet is the network picked */}
          {!offEvm && (
            <>
              <ReceivedNotice />
              <FeeRiseNotice />
              <TestFundsNotice />
            </>
          )}
          {/* in the first paint, hidden or shown before the app's JavaScript runs: nothing below it moves */}
          {/* no fade on the title: it paints with the page, not after the app's JavaScript frees the phone */}
          <div className="gl-pagehead mb-6 gap-4 sm:mb-8">
            <div>
              <h1 className="t-display-m text-foreground">{title}</h1>
              {shownSubtitle && (
                <p className="mt-2 max-w-[60ch] text-[15px] leading-relaxed text-mute">
                  {shownSubtitle}
                </p>
              )}
            </div>
            {/* wraps under large text instead of pushing past a phone's edge */}
            {shownActions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-x-2 gap-y-1">{shownActions}</div>}
          </div>
          <div className="rise rise-1">{children}</div>
        </main>

        <footer className="mx-auto w-full max-w-[1120px] px-4 pb-8 sm:px-8">
          <div className="flex flex-col gap-3 border-t border-line pt-5 text-[12.5px] text-mute sm:flex-row sm:items-center sm:justify-between">
            <p>
              {!networkSettled
                ? "Gloam. Not investment, legal or tax advice."
                : solana
                ? `Gloam on Solana ${SOLANA_RINGS_NETWORK === "devnet" ? "devnet" : "mainnet"}. Not investment, legal or tax advice.`
                : starknet
                ? `Gloam on Starknet ${STARKNET_NETWORK === "mainnet" ? "mainnet" : STARKNET_NETWORK === "sepolia" ? "Sepolia" : "devnet"}. Not investment, legal or tax advice.`
                : !network.testnet
                ? `Gloam on ${network.label} mainnet. Not investment, legal or tax advice.`
                : isTempo
                  ? "Gloam on Tempo testnet. Private stablecoin payments for people and agents."
                  : `Gloam on ${network.label} testnet. Not investment, legal or tax advice.`}
            </p>
            <div className="-my-2 flex flex-wrap items-center gap-x-4 sm:my-0 sm:gap-y-2">
              {SHOW_TESTNETS && (
                <IntentLink href="/docs/testnet" className={FOOT_LINK}>
                  Testnet guide
                </IntentLink>
              )}
              <IntentLink href="/app/settings#help" className={FOOT_LINK}>
                Help
              </IntentLink>
              <IntentLink href="/privacy" className={FOOT_LINK}>
                Privacy
              </IntentLink>
              <IntentLink href="/terms" className={FOOT_LINK}>
                Terms
              </IntentLink>
              <IntentLink href="/cookies" className={FOOT_LINK}>
                Cookies
              </IntentLink>
              <a href="https://t.me/gloamhq" target="_blank" rel="noreferrer" className={FOOT_LINK}>
                Telegram
              </a>
              <a href="https://x.com/gloamtrade" target="_blank" rel="noreferrer" className={FOOT_LINK}>
                X
              </a>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
