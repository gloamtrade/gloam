"use client";

/**
 * On every app page: payments to this account's Gloam address that just landed
 * in the balance on their own (lib/autoReceive). "Received 25 USDC", with the
 * payer's private note when there is one, and the network when it isn't the
 * one shown. Landed is not secured: until a payment is moved into a note only
 * this browser knows (lib/claimSweep), its sender can still move it back, so
 * the notice says which it is. It stays until closed or the page changes account.
 *
 * Payments found moved back before they were secured (lib/claimSweep
 * PAYMENTS_MOVED_BACK_EVENT) get their own notice, so one never just leaves the
 * balance with no word.
 */
import { useEffect, useSyncExternalStore } from "react";
import { PAYMENTS_RECEIVED_EVENT, receivedLabel, type ReceivedPayment } from "@/lib/autoReceive";
import { networkOfNote } from "@/lib/cashOutSplit";
import { PAYMENTS_MOVED_BACK_EVENT, type MovedBackPayment } from "@/lib/claimSweep";
import { useAppAccount } from "@/lib/demo";
import { getAllNotes, onNotesSaved } from "@/lib/noteVault";
import { useWalletState } from "@/hooks/useWalletState";
import { useNetwork } from "./NetworkProvider";

const NONE: ReceivedPayment[] = [];
const NONE_BACK: MovedBackPayment[] = [];

/** Whether every note named (comma separated) is secured in this browser. */
function allSecured(ids: string): boolean {
  if (!ids) return false;
  const notes = getAllNotes();
  return ids.split(",").every((id) => notes.some((n) => n.id === id && n.secured));
}

export function ReceivedNotice() {
  const { address } = useAppAccount();
  const { network, setNetworkKey } = useNetwork();
  // what landed is the connected wallet's: gone on sign out or a switch of account
  const [landed, setLanded] = useWalletState<ReceivedPayment[]>(address, NONE);
  const [back, setBack] = useWalletState<MovedBackPayment[]>(address, NONE_BACK);

  useEffect(() => {
    const on = (e: Event) => {
      const more = (e as CustomEvent<ReceivedPayment[]>).detail;
      if (!Array.isArray(more) || more.length === 0) return;
      setLanded((was) => [...more, ...was].slice(0, 6));
    };
    const onBack = (e: Event) => {
      const more = (e as CustomEvent<MovedBackPayment[]>).detail;
      if (!Array.isArray(more) || more.length === 0) return;
      setBack((was) => [...more, ...was].slice(0, 6));
    };
    window.addEventListener(PAYMENTS_RECEIVED_EVENT, on);
    window.addEventListener(PAYMENTS_MOVED_BACK_EVENT, onBack);
    return () => {
      window.removeEventListener(PAYMENTS_RECEIVED_EVENT, on);
      window.removeEventListener(PAYMENTS_MOVED_BACK_EVENT, onBack);
    };
  }, [setLanded, setBack]);

  // read again on every save here, so the line turns to secured once the move lands
  const ids = landed
    .map((p) => p.noteId)
    .filter(Boolean)
    .join(",");
  const secured = useSyncExternalStore(
    onNotesSaved,
    () => allSecured(ids),
    () => false
  );

  if (!address || (landed.length === 0 && back.length === 0)) return null;

  return (
    <>
      {back.length > 0 && (
        <MovedBack payments={back} shownChainId={network.chainId} onClose={() => setBack(NONE_BACK)} />
      )}
      {landed.length > 0 && (
        <Landed
          landed={landed}
          secured={secured}
          shownKey={network.key}
          onShow={setNetworkKey}
          onClose={() => setLanded(NONE)}
        />
      )}
    </>
  );
}

function Landed({
  landed,
  secured,
  shownKey,
  onShow,
  onClose,
}: {
  landed: ReceivedPayment[];
  secured: boolean;
  shownKey: string;
  onShow: (key: ReceivedPayment["networkKey"]) => void;
  onClose: () => void;
}) {
  const first = landed[0]!;
  const elsewhere = landed.find((p) => p.networkKey !== shownKey);
  const others = landed.length - 1;
  const many = landed.length > 1;

  return (
    <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-[14px] bg-sealed-soft px-4 py-3 text-[13.5px] leading-relaxed text-on-tint">
      <div className="min-w-0">
        <p>
          <span className="font-medium">Received {first.label}</span>
          {first.networkKey !== shownKey ? ` on ${first.network}` : ""}
          {others > 0 ? `, and ${others} more ${others === 1 ? "payment" : "payments"}` : ""}. It&apos;s in your private balance.
        </p>
        {first.note && <p className="mt-0.5 truncate text-soft">&ldquo;{first.note}&rdquo;</p>}
        <p className="mt-0.5 text-soft">
          {secured
            ? `Secured. Only you can spend ${many ? "them" : "it"} now.`
            : `Not secured yet. Until ${many ? "they are" : "it is"}, the sender can still move ${many ? "them" : "it"} back.`}
        </p>
        {elsewhere && (
          <button
            type="button"
            className="mt-1 inline-flex min-h-10 items-center font-medium underline underline-offset-4"
            onClick={() => onShow(elsewhere.networkKey)}
          >
            Show {elsewhere.network}
          </button>
        )}
      </div>
      <CloseButton onClick={onClose} className="text-on-tint" />
    </div>
  );
}

function MovedBack({
  payments,
  shownChainId,
  onClose,
}: {
  payments: MovedBackPayment[];
  shownChainId: number;
  onClose: () => void;
}) {
  const first = payments[0]!;
  const net = networkOfNote(first);
  const label = net ? receivedLabel(net, first.amountWei, first.asset) : null;
  const others = payments.length - 1;

  return (
    <div role="alert" className="mb-4 flex items-start justify-between gap-3 rounded-[14px] bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-foreground">
      <div className="min-w-0">
        <p>
          <span className="font-medium">
            {label ?? "A payment"}
            {net && net.chainId !== shownChainId ? ` on ${net.label}` : ""}
            {others > 0 ? ` and ${others} more ${others === 1 ? "payment" : "payments"} are` : " is"} not in your balance.
          </span>{" "}
          {others > 0
            ? "The sender moved them back before they were secured."
            : "The sender moved this payment back before it was secured."}
        </p>
        <p className="mt-0.5 text-soft">If that was you on another device, you can ignore this.</p>
      </div>
      <CloseButton onClick={onClose} className="text-foreground" />
    </div>
  );
}

function CloseButton({ onClick, className }: { onClick: () => void; className: string }) {
  return (
    <button
      type="button"
      aria-label="Close"
      className={`-mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-panel/60 ${className}`}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}
