"use client";

/**
 * Settings: wallet notes (lib/walletNotes). Shown while NEXT_PUBLIC_WALLET_NOTES
 * is on, nowhere else.
 */
import { useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { WalletNotesError } from "@gloamtrade/sdk";
import { useAppAccount } from "@/lib/demo";
import { EMBEDDED_CONNECTOR_ID, signInTo } from "@/lib/embeddedWallet";
import { RecoveryError } from "@/lib/recovery";
import { publicClientFor } from "@/lib/rhClient";
import { isTempoWallet } from "@/lib/tempoWallet";
import {
  WALLET_NOTES_EVENT,
  rebuildFromChain,
  turnOffWalletNotes,
  turnOnWithPasskey,
  turnOnWithWallet,
  walletNotesStatus,
  type RebuildResult,
  type WalletNotesStatus,
} from "@/lib/walletNotes";
import { walletNotesOn } from "@/lib/walletNotesFlag";
import { useNetwork } from "./NetworkProvider";

type Message = { tone: "ok" | "error"; text: string } | null;
type Busy = "wallet" | "passkey-new" | "passkey" | "find" | "deep" | "off" | null;

function errorText(e: unknown): string {
  if (e instanceof WalletNotesError || e instanceof RecoveryError) return e.message;
  const m = e instanceof Error ? e.message : "";
  if (/reject|denied|cancel/i.test(m)) return "The request was closed. Nothing changed.";
  return "That didn't work. Nothing changed. Try again.";
}

function foundText(r: RebuildResult): string {
  const parts = [r.added ? `Added ${r.added} ${r.added === 1 ? "note" : "notes"} from the chain.` : "Nothing new on this network."];
  if (r.unread) {
    parts.push(
      `${r.unread} ${r.unread === 1 ? "payment's change is" : "payments' change is"} on the chain without its amount (a payment link): your backup has it.`,
    );
  }
  return parts.join(" ");
}

export function WalletNotesCard() {
  const { address, isConnected, connector, demo } = useAppAccount();
  const { signMessageAsync } = useSignMessage();
  const { network } = useNetwork();
  const [status, setStatus] = useState<WalletNotesStatus>({ on: false });
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message>(null);
  const [confirmOff, setConfirmOff] = useState(false);

  const active = isConnected && !demo && Boolean(address);
  // A Gloam wallet's signatures are made and kept by Turnkey; Tempo Wallet signs with a passkey, differently each time.
  const embedded = active && connector?.id === EMBEDDED_CONNECTOR_ID;
  const walletOk = active && !embedded && !isTempoWallet(connector);

  useEffect(() => {
    if (!walletNotesOn()) return;
    let live = true;
    const read = () => void walletNotesStatus().then((s) => live && setStatus(s)).catch(() => undefined);
    read();
    window.addEventListener(WALLET_NOTES_EVENT, read);
    return () => {
      live = false;
      window.removeEventListener(WALLET_NOTES_EVENT, read);
    };
  }, [address]);

  if (!walletNotesOn()) return null;

  async function run(kind: Exclude<Busy, null>, task: () => Promise<string>) {
    if (busy) return;
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ tone: "ok", text: await task() });
    } catch (e) {
      setMessage({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const find = async (deep: boolean) => {
    if (!network.pool) return "This network has no vault yet.";
    return foundText(await rebuildFromChain(publicClientFor(network), network, { deep }));
  };

  const turnedOn = async () => {
    // look on the network shown now: a device that had none of these notes gets them back
    const found = await find(false).catch(() => null);
    return found ? `Wallet notes are on. ${found}` : "Wallet notes are on.";
  };

  return (
    <section id="wallet-notes" className="gl-card scroll-mt-24">
      <header className="max-sm:px-5 max-sm:pt-5 sm:px-6 sm:pt-6">
        <h2 className="text-[17px] text-foreground">Wallet notes</h2>
        <p className="mt-1 max-w-[62ch] text-[13.5px] leading-relaxed text-mute">
          Make new private notes and your Gloam address from your wallet, so signing in on any device finds your private
          balance on the chain. Nothing about it is sent to us.
        </p>
        <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-faint">
          Anyone with this signature or passkey can spend your private balance, so sign it on gloam.trade and nowhere else.
          Notes you have now stay as they are and keep working. Your Gloam address changes once; the old one still opens
          payments here and in your backup.
        </p>
      </header>
      <div className="mt-2 divide-y divide-line pb-1 max-sm:px-5 max-sm:pb-4 sm:px-6 sm:pb-5">
        {!active ? (
          <div className="py-4">
            <p className="text-[14px] text-foreground">Off</p>
            <p className="mt-0.5 text-[13px] text-mute">{signInTo("set up wallet notes")}</p>
          </div>
        ) : status.on ? (
          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-[14px] text-foreground">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-sealed" />
                  Wallet notes are on
                </p>
                <p className="mt-0.5 text-[13px] text-mute">{status.kind === "passkey" ? "With a passkey" : "With your wallet"}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => run("find", () => find(false))} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                  {busy === "find" ? "Looking…" : "Find my notes"}
                </button>
                <button type="button" onClick={() => run("deep", () => find(true))} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                  {busy === "deep" ? "Looking…" : "Look deeper"}
                </button>
                {!confirmOff ? (
                  <button type="button" onClick={() => setConfirmOff(true)} disabled={Boolean(busy)} className="btn btn-ghost btn-sm">
                    Turn off
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmOff(false);
                        void run("off", async () => {
                          await turnOffWalletNotes();
                          return "Wallet notes are off. New notes are random again; the ones you have keep working.";
                        });
                      }}
                      disabled={Boolean(busy)}
                      className="btn btn-ink btn-sm"
                    >
                      {busy === "off" ? "Turning off…" : "Turn off"}
                    </button>
                    <button type="button" onClick={() => setConfirmOff(false)} className="btn btn-ghost btn-sm">
                      Keep it on
                    </button>
                  </>
                )}
              </div>
            </div>
            <p className="mt-3 max-w-[62ch] text-[13px] leading-relaxed text-mute">
              Look deeper checks every deposit in this vault, which finds money brought over from another chain. It takes longer.
            </p>
          </div>
        ) : (
          <div className="py-4">
            <p className="text-[14px] text-foreground">Off</p>
            <p className="mt-0.5 max-w-[62ch] text-[13px] leading-relaxed text-mute">
              {embedded
                ? "A Gloam wallet's signatures are kept by our wallet provider, so wallet notes use a passkey."
                : walletOk
                  ? "Your wallet signs twice. A wallet that signs differently each time can't be used; your balance then stays on this device and in your backup."
                  : "This wallet can't make wallet notes. Use a passkey."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {walletOk && (
                <button
                  type="button"
                  onClick={() =>
                    run("wallet", async () => {
                      await turnOnWithWallet({ address: address as string, sign: (message) => signMessageAsync({ message }) });
                      return turnedOn();
                    })
                  }
                  disabled={Boolean(busy)}
                  className="btn btn-ink btn-sm"
                >
                  {busy === "wallet" ? "Waiting for your wallet…" : "Use my wallet"}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  run("passkey-new", async () => {
                    await turnOnWithPasskey("create");
                    return turnedOn();
                  })
                }
                disabled={Boolean(busy)}
                className={walletOk ? "btn btn-ghost btn-sm" : "btn btn-ink btn-sm"}
              >
                {busy === "passkey-new" ? "Waiting for your passkey…" : "Make a passkey"}
              </button>
              <button
                type="button"
                onClick={() =>
                  run("passkey", async () => {
                    await turnOnWithPasskey("use");
                    return turnedOn();
                  })
                }
                disabled={Boolean(busy)}
                className="btn btn-ghost btn-sm"
              >
                {busy === "passkey" ? "Waiting for your passkey…" : "Use my passkey"}
              </button>
            </div>
          </div>
        )}
        {message && (
          <p role={message.tone === "error" ? "alert" : "status"} className={`py-3 text-[13px] leading-relaxed ${message.tone === "error" ? "text-danger" : "text-sealed"}`}>
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}
