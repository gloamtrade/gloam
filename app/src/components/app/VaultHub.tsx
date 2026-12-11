"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { VaultHome } from "./VaultHome";
import { useNetwork } from "./NetworkProvider";
import { swapOpenTo, vaultSwapRouter } from "@/lib/vaultSwap";
import { swapLinkMove, swapLinkNetwork, swapsElsewhereNote } from "@/lib/swapLink";
import { SwapsElsewhere } from "./SwapLinkBanner";
import { useAppAccount } from "@/lib/demo";
import {
  vaultActionFromUrl,
  vaultActionSearch,
  vaultHashAfterQuery,
  vaultActionsFor,
  type VaultActionId,
} from "@/lib/vaultHub";
import { SOLANA_VAULT_ACTIONS, missingOnSolana } from "@/lib/solanaRings/vaultActions";
import { solanaLinkKind } from "@/lib/solanaRings/claimLink";
import { SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_VAULT_ACTIONS, missingOnStarknet } from "@/lib/starknetPrivacy/vaultActions";
import { starknetLinkKind } from "@/lib/starknetPrivacy/requestLink";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";

/**
 * The Vault: every private money move, each a page of its own. With no action
 * in the URL it opens on the overview (VaultHome), which shows the private
 * balance next to the public wallet and names every action with one line. An
 * action opens on its own, with no row of the others above it (review, 7 Dec
 * 2026: the row put every feature in front of you at once); the nav, the phone
 * tab bar and the overview are the ways between them. The URL (?tab=, and ?mode= for Pay's parts) says which,
 * so links and the old /app/shield, /app/move and /app/send redirects keep
 * working (lib/vaultHub).
 */

const noopSubscribe = () => () => {};

function PanelSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" aria-busy="true">
      <div className="gl-card h-[420px] motion-safe:animate-pulse" />
      <div className="gl-card h-[220px] motion-safe:animate-pulse" />
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the vault">
      <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      <div className="gl-card h-[380px] motion-safe:animate-pulse xl:h-[190px]" />
    </div>
  );
}

// Each action is its own chunk, fetched when its tab opens. The views only
// render in the browser (see `hydrated` below), so nothing is lost on the
// server, and opening the vault no longer downloads every action's code.
const ShieldView = dynamic(() => import("./ShieldView").then((m) => m.ShieldView), {
  ssr: false,
  loading: PanelSkeleton,
});
const MoveView = dynamic(() => import("./MoveView").then((m) => m.MoveView), {
  ssr: false,
  loading: PanelSkeleton,
});
const TradeView = dynamic(() => import("./TradeView").then((m) => m.TradeView), {
  ssr: false,
  loading: PanelSkeleton,
});
const VaultSwapView = dynamic(() => import("./VaultSwapView").then((m) => m.VaultSwapView), {
  ssr: false,
  loading: PanelSkeleton,
});
const SendView = dynamic(() => import("./SendView").then((m) => m.SendView), {
  ssr: false,
  loading: PanelSkeleton,
});
const AgentTopUpsView = dynamic(() => import("./AgentTopUpsView").then((m) => m.AgentTopUpsView), {
  ssr: false,
  loading: PanelSkeleton,
});
// Solana's and Starknet's vaults the same way: fetched once that network is
// picked, so a visitor on an EVM network never downloads them (or @solana/kit).
const SolanaVaultHome = dynamic(() => import("./SolanaVault").then((m) => m.SolanaVaultHome), {
  ssr: false,
  loading: HomeSkeleton,
});
const SolanaVaultPanel = dynamic(() => import("./SolanaVault").then((m) => m.SolanaVaultPanel), {
  ssr: false,
  loading: PanelSkeleton,
});
const StarknetVaultHome = dynamic(() => import("./StarknetVault").then((m) => m.StarknetVaultHome), {
  ssr: false,
  loading: HomeSkeleton,
});
const StarknetVaultPanel = dynamic(() => import("./StarknetVault").then((m) => m.StarknetVaultPanel), {
  ssr: false,
  loading: PanelSkeleton,
});

export function VaultHub() {
  const router = useRouter();
  const sp = useSearchParams();
  const { network, networkKey, setNetworkKey, settled, solana, starknet, selectSolana, selectStarknet } = useNetwork();
  const { address } = useAppAccount();
  // The views read the saved network and wallet, which only exist in the
  // browser: render them once hydrated (this suspends apart from the network
  // provider, which can settle first) so server and client HTML always match.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // Tokenized stocks only trade on Robinhood Chain testnet and swaps only where a
  // vault swap router is deployed, so those actions drop out elsewhere.
  // On Solana, Solana's own four (lib/solanaRings/vaultActions).
  const actions = solana
    ? SOLANA_VAULT_ACTIONS
    : starknet
      ? STARKNET_VAULT_ACTIONS
      : vaultActionsFor({
        swap: vaultSwapRouter(network.chainId) !== null && swapOpenTo(address),
        stocks: Boolean(network.stocks),
      });

  // A claim link's fragment (#claim=…) opens Receive; Pay reads and clears it.
  const [hash, setHash] = useState("");
  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const tab = sp.get("tab");
  const mode = sp.get("mode");
  // Pay clears that fragment without a hashchange, so once the URL names
  // another action (the nav's Pay privately or Cash out after a claim) it is
  // read again, and a claim already taken no longer marks Receive.
  const query = sp.toString();
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address bar changed under Next's router: read its fragment again
    setHash((kept) => vaultHashAfterQuery(kept, window.location.hash, tab, mode));
  }, [query, tab, mode]);
  // Pay follows ?mode= and writes its own changes back (a claim opening
  // Receive, say), so the row always marks what is on screen.
  const action = vaultActionFromUrl(tab, mode, hash, actions);
  const current = actions.find((a) => a.id === action) ?? null;

  // A swap link (lib/swapLink) names its network: move there once, as a
  // payment request does, so Swap opens even from a network without swaps.
  // Once per link, so switching back by hand afterwards sticks.
  const swapLinkTo = tab === "swap" ? swapLinkNetwork(hash) : null;
  const [switchedFor, setSwitchedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!settled || !swapLinkTo || switchedFor === hash) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is read after mount; this marks the link as moved for
    setSwitchedFor(hash);
    // with Solana or Starknet picked it moves even to the last EVM network, which leaves them
    const to = swapLinkMove(swapLinkTo, networkKey, solana || starknet);
    if (to) setNetworkKey(to);
  }, [settled, swapLinkTo, switchedFor, hash, networkKey, setNetworkKey, solana, starknet]);
  const switching = Boolean(swapLinkTo && swapLinkTo !== networkKey && switchedFor !== hash);

  // A Solana claim link (#sol=...) or request (#solreq=...) opens on Solana,
  // whatever network this browser had picked. Once per link, so picking
  // another network by hand afterwards sticks.
  const solLink = SOLANA_RINGS_ENABLED ? solanaLinkKind(hash) : null;
  const [solSwitchedFor, setSolSwitchedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!settled || !solLink || solSwitchedFor === hash) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is read after mount; this marks the link as moved for
    setSolSwitchedFor(hash);
    if (!solana) selectSolana();
  }, [settled, solLink, solSwitchedFor, hash, solana, selectSolana]);
  const toSolana = Boolean(solLink && !solana && solSwitchedFor !== hash);

  // A Starknet claim link (#sn=...) or request (#snreq=...) opens on Starknet the same way.
  const snLink = STARKNET_ENABLED ? starknetLinkKind(hash) : null;
  const [snSwitchedFor, setSnSwitchedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!settled || !snLink || snSwitchedFor === hash) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is read after mount; this marks the link as moved for
    setSnSwitchedFor(hash);
    if (!starknet) selectStarknet();
  }, [settled, snLink, snSwitchedFor, hash, starknet, selectStarknet]);
  const toStarknet = Boolean(snLink && !starknet && snSwitchedFor !== hash);

  // A claim link, a payment request or a link that names its network is for an
  // EVM network: on Solana it moves back there (the network it names, or the
  // last one), so the link opens as it always did. Solana's and Starknet's own links stay.
  const evmLink = (solana || starknet) && !solLink && !snLink && (hash.startsWith("#claim=") || mode === "pay" || Boolean(sp.get("net")));
  useEffect(() => {
    if (evmLink) setNetworkKey(networkKey);
  }, [evmLink, networkKey, setNetworkKey]);

  function select(id: VaultActionId) {
    if (id === action || !actions.some((a) => a.id === id)) return;
    setHash("");
    router.replace(`/app/vault${vaultActionSearch(id, window.location.search)}`, { scroll: false });
  }

  // The network and wallet only exist in the browser; until they are read (or
  // while a Solana or Starknet link moves the app there), a calm placeholder the shape of what comes.
  if (!hydrated || !settled || toSolana || toStarknet) {
    return tab ? (
      <div className="space-y-6">
        <div className="h-[68px] w-full rounded-[20px] bg-surface-2 motion-safe:animate-pulse sm:h-12 sm:max-w-[560px] sm:rounded-full" />
        <PanelSkeleton />
      </div>
    ) : (
      <HomeSkeleton />
    );
  }

  if (starknet && !evmLink) {
    if (!current) return <StarknetVaultHome missing={missingOnStarknet(tab)} />;
    return (
      <div className="space-y-6">
        <div id="vault-panel" className="min-w-0">
          <StarknetVaultPanel id={current.id} onReceive={() => select("receive")} />
        </div>
      </div>
    );
  }

  if (solana && !evmLink) {
    if (!current) return <SolanaVaultHome missing={missingOnSolana(tab)} />;
    return (
      <div className="space-y-6">
        <div id="vault-panel" className="min-w-0">
          <SolanaVaultPanel id={current.id} onReceive={() => select("receive")} />
        </div>
      </div>
    );
  }

  if (!current) {
    // A swap link on its way to its network: the Swap tab opens once there.
    if (switching) {
      return (
        <div className="space-y-6">
          <PanelSkeleton />
        </div>
      );
    }
    // Swap asked for on a network without it: say where it runs, not just the overview.
    const swapNote = tab === "swap" ? swapsElsewhereNote(networkKey, hash) : null;
    return (
      <div className="space-y-6">
        {swapNote && <SwapsElsewhere note={swapNote} onSwitch={setNetworkKey} />}
        <VaultHome actions={actions} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div id="vault-panel" className="min-w-0">
        <Suspense fallback={<PanelSkeleton />}>
          {current.id === "shield" && <ShieldView />}
          {current.id === "trade" && <TradeView />}
          {current.id === "swap" && <VaultSwapView />}
          {current.id === "send" && <SendView />}
          {current.id === "topups" && <AgentTopUpsView />}
          {current.tab === "move" && <MoveView />}
        </Suspense>
      </div>
    </div>
  );
}
