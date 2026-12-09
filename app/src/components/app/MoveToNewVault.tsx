"use client";

/**
 * Move to the new vault: shown on a network that moved to its post-quantum
 * vault (lib/pqVaults) while this account still holds notes in the old one.
 * One action moves them all, one note per transaction (lib/vaultMove), with
 * each note's progress, and a retry for any that did not go.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { useConfig } from "wagmi";
import { Mark } from "@/components/Logo";
import { Spinner } from "@/components/ui/Spinner";
import { writeContract as writeContractNow } from "wagmi/actions";
import { VAULT_MOVE_ROUTER_ABI } from "@gloamtrade/sdk";
import { DEMO_ADDRESS, useDemoLive } from "@/lib/demo";
import type { GloamNetwork } from "@/lib/networks";
import { onNotesSaved, unlockNoteVault } from "@/lib/noteVault";
import { oldVaultNetwork } from "@/lib/pqVaults";
import { publicClientFor } from "@/lib/rhClient";
import { assetLabel, formatAssetAmount, formatFeePercent, loadWalletNotes, type LocalNote } from "@/lib/shield";
import { moveAll, moveTotals, oldVaultBusy, oldVaultNotes, type MoveItem, type MoveStatus } from "@/lib/vaultMove";
import { appMoveEnv, readOldVaultFeeBps } from "@/lib/vaultMoveApp";

/** This account's notes in `network`'s old vault: the ones that can move now, and the ones waiting on something. */
export function useOldVaultNotes(address: string | null | undefined, network: GloamNetwork) {
  const demo = useDemoLive();
  const wallet = demo ? address || DEMO_ADDRESS : address;
  const old = useMemo(() => oldVaultNetwork(network), [network]);
  const [stored, setStored] = useState<LocalNote[]>([]);
  const read = useCallback(() => setStored(old && wallet ? loadWalletNotes(wallet, old) : []), [old, wallet]);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => live && read());
    void unlockNoteVault().then(() => live && read());
    const off = onNotesSaved(read);
    return () => {
      live = false;
      off();
    };
  }, [read]);
  // the recording demo's notes change under it: read on every render, like the balance does
  const notes = demo && old && wallet ? loadWalletNotes(wallet, old) : stored;
  const movable = useMemo(() => oldVaultNotes(notes, network), [notes, network]);
  const busy = useMemo(() => oldVaultBusy(notes, network), [notes, network]);
  return { movable, busy, refresh: read };
}

const STATUS_TEXT: Record<MoveStatus, string> = {
  waiting: "Waiting",
  proving: "Proving",
  sending: "Sending",
  landing: "Landing",
  done: "Moved",
  retired: "Nothing to move",
  held: "Not moved",
  failed: "Not moved",
};

const settled = (s: MoveStatus) => s === "done" || s === "retired";
const stopped = (s: MoveStatus) => s === "failed" || s === "held";

/** How far along the line one note is: nothing until it starts, then proving, sending, landing, there. */
const REACH: Record<MoveStatus, number> = {
  waiting: 0,
  proving: 0.3,
  sending: 0.6,
  landing: 0.85,
  done: 1,
  retired: 1,
  held: 0,
  failed: 0,
};

function VaultStop({ name, fresh }: { name: string; fresh?: boolean }) {
  return (
    <div className="flex w-[72px] shrink-0 flex-col items-center gap-1.5 text-center">
      <span
        className={`grid h-8 w-8 place-items-center rounded-full ${fresh ? "bg-sealed-soft" : "border border-line bg-surface opacity-60"}`}
      >
        <Mark size={16} />
      </span>
      <span className={`text-[11.5px] leading-tight ${fresh ? "text-foreground" : "text-mute"}`}>{name}</span>
    </div>
  );
}

/**
 * The move drawn as one straight line from the old vault to the new one: it
 * fills as the notes go, a dot runs the stretch still to cover, and one line
 * under it says what is moving now. What did not move is listed with why.
 */
function MoveLine({ items, running }: { items: MoveItem[]; running: boolean }) {
  const total = items.length || 1;
  const reach = Math.min(1, items.reduce((sum, it) => sum + REACH[it.status], 0) / total);
  const now = running ? items.find((it) => !settled(it.status) && !stopped(it.status)) : undefined;
  const moved = items.filter((it) => it.status === "done");
  const notMoved = items.filter((it) => stopped(it.status));
  const amount = (it: MoveItem) =>
    `${formatAssetAmount(BigInt(it.status === "done" ? it.movesWei : it.amountWei), it.asset)} ${assetLabel(it.asset)}`;

  return (
    <div className="mt-4 rounded-[16px] bg-surface px-4 py-4" role="status" aria-live="polite">
      <span className="sr-only">{`Old vault to new vault, ${Math.round(reach * 100)}% moved.`}</span>
      <div className="flex items-start">
        <VaultStop name="Old vault" />
        <div aria-hidden className="relative mx-1.5 mt-[15px] h-[2px] min-w-10 flex-1 rounded-full bg-line">
          <span
            className="absolute inset-0 origin-left rounded-full bg-foreground transition-transform duration-500 ease-out motion-reduce:transition-none"
            style={{ transform: `scaleX(${reach})` }}
          />
          {running && reach < 1 && (
            <span className="absolute inset-y-0 right-0" style={{ left: `${reach * 100}%` }}>
              <span className="gl-route-dot absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-foreground motion-reduce:hidden" />
            </span>
          )}
        </div>
        <VaultStop name="New vault" fresh />
      </div>

      {now ? (
        <p className="mt-4 flex items-center gap-2 text-[13.5px] leading-snug text-foreground">
          <Spinner />
          <span className="tnum min-w-0">
            {now.status === "waiting" ? "Moving" : STATUS_TEXT[now.status]} {amount(now)}
          </span>
        </p>
      ) : (
        moved.length > 0 && (
          <p className="tnum mt-4 text-[13.5px] leading-snug text-foreground">
            {moved.map(amount).join(", ")} <span className="text-mute">in the new vault</span>
          </p>
        )
      )}

      {notMoved.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[12.5px] text-danger">
          {notMoved.map((it) => (
            <li key={it.id} className="tnum">
              {amount(it)}: {it.reason ?? STATUS_TEXT[it.status]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MoveToNewVault({ network, address }: { network: GloamNetwork; address: Address }) {
  const wagmiConfig = useConfig();
  const { movable, busy, refresh } = useOldVaultNotes(address, network);
  const [items, setItems] = useState<MoveItem[] | null>(null);
  const [running, setRunning] = useState(false);
  const [feeBps, setFeeBps] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const runRef = useRef(false);
  const demo = useDemoLive();

  // The old vault's fee, for the line under the totals (the move reads it again when it runs).
  useEffect(() => {
    const old = oldVaultNetwork(network);
    if (!old?.pool || movable.length === 0) return;
    if (demo) {
      void Promise.resolve().then(() => setFeeBps(0));
      return;
    }
    let live = true;
    readOldVaultFeeBps(publicClientFor(network), old.pool)
      .then((bps) => live && setFeeBps(bps))
      .catch(() => live && setFeeBps(null));
    return () => {
      live = false;
    };
  }, [network, movable.length, demo]);

  const totals = useMemo(() => [...moveTotals(movable, feeBps ?? 0).values()], [movable, feeBps]);
  const finished = items !== null && !running;
  const allMoved = finished && items.every((i) => settled(i.status));
  const left = items?.filter((i) => !settled(i.status)) ?? [];

  const start = useCallback(async () => {
    if (runRef.current) return;
    const todo = movable;
    if (todo.length === 0) return;
    runRef.current = true;
    setRunning(true);
    setProblem(null);
    setItems(todo.map((n) => ({ id: n.id, asset: n.asset, amountWei: n.amountWei, movesWei: n.amountWei, status: "waiting" })));
    try {
      const env = appMoveEnv(network, address, ({ to, args, gas }) =>
        writeContractNow(wagmiConfig, {
          address: to,
          abi: VAULT_MOVE_ROUTER_ABI,
          functionName: "migrate",
          args,
          ...(gas ? { gas } : {}),
          chainId: network.chainId as never,
        }) as Promise<Hex>
      );
      await moveAll(env, todo, (item, i) =>
        setItems((prev) => (prev ? prev.map((x, j) => (j === i ? item : x)) : prev))
      );
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
    } finally {
      runRef.current = false;
      setRunning(false);
      refresh();
    }
  }, [movable, network, address, wagmiConfig, refresh]);

  // nothing in the old vault, and no run to report on
  if (!network.legacyVault || !network.moveRouter) return null;
  if (movable.length === 0 && busy.length === 0 && items === null) return null;

  const doneCount = items?.filter((i) => settled(i.status)).length ?? 0;
  const total = items?.length ?? 0;
  const head = allMoved
    ? "Moved to the new vault"
    : running
      ? `Moving ${Math.min(doneCount + 1, total)} of ${total}`
      : "Move to the new vault";
  const sub = allMoved
    ? "Your balance is in the new vault and ready to use."
    : running
      ? "Keep this tab open. Each one takes a few seconds to prove."
      : finished && left.length > 0
        ? `${doneCount} of ${total} moved. The rest are below.`
        : `Your ${network.label} balance is in the old vault. Move it once to keep using it. The new vault checks post-quantum proofs.`;

  return (
    <section aria-labelledby="vault-move-title" className="gl-card overflow-hidden">
      <div className="flex gap-4 max-sm:p-5 sm:px-6 sm:py-5">
        <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sealed-soft text-sealed">
          {allMoved ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
              <path d="M4 12h14M13 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="vault-move-title" className="text-[15px] text-foreground">
            {head}
          </h2>
          <p className="mt-0.5 max-w-[62ch] text-[13px] leading-relaxed text-mute" aria-live="polite">
            {sub}
          </p>

          {items === null && totals.length > 0 && (
            <>
              <ul className="tnum mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-foreground">
                {totals.map((t) => (
                  <li key={t.asset}>
                    {formatAssetAmount(t.amount, t.asset)} {assetLabel(t.asset)}
                  </li>
                ))}
              </ul>
              {feeBps !== null && feeBps > 0 && (
                <p className="mt-1 text-[12.5px] text-mute">The old vault keeps its {formatFeePercent(feeBps)} cash-out fee on the way out.</p>
              )}
            </>
          )}

          {busy.length > 0 && items === null && (
            <p className="mt-2 text-[12.5px] text-mute">
              {busy.length === 1 ? "One more can move once what it waits on is done." : `${busy.length} more can move once what they wait on is done.`}
            </p>
          )}

          {items !== null && <MoveLine items={items} running={running} />}

          {problem && <p className="mt-2 text-[13px] text-danger">{problem}</p>}

          {!running && !allMoved && movable.length > 0 && (
            <button type="button" onClick={() => void start()} className="btn btn-ink btn-sm mt-4">
              {finished ? "Try again" : "Move to the new vault"}
            </button>
          )}
          {allMoved && (
            <button type="button" onClick={() => setItems(null)} className="mt-3 text-[13px] text-mute underline-offset-4 hover:text-foreground hover:underline">
              Close
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
