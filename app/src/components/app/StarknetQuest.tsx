"use client";

/**
 * Receive's Starknet Quest card: link the Starknet wallet someone uses on
 * Starknet Quest to this private account, for the Gloam quest there
 * (lib/starknetPrivacy/quest). The open account's key signs the link in this
 * tab (StarknetAccount's `quest`), and /api/starknet/quest/link keeps it so
 * Starknet Quest's check (/api/starknet/quest) can find the account. The link
 * never goes on chain.
 *
 * Shown only when NEXT_PUBLIC_STARKNET_QUEST is "1" and the account is open.
 */
import { useState, type FormEvent } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { shortStark, useStarknet } from "./StarknetAccount";
import { StarknetAddressField, isStarkAddress } from "./StarknetParts";

export const STARKNET_QUEST_ON = process.env.NEXT_PUBLIC_STARKNET_QUEST === "1";

const LINK_PATH = "/api/starknet/quest/link";

type Shown = { kind: "idle" } | { kind: "linking" } | { kind: "linked"; wallet: string; account: string } | { kind: "error"; message: string };

/** What a refused link says, plainly. */
function refusal(status: number, body: { error?: string; taken?: string; linked?: string } | null): string {
  const code = body?.error;
  if (code === "already_linked") {
    return body?.taken === "account" && body.linked
      ? `This account is already linked to ${shortStark(body.linked)}.`
      : "That wallet is already linked to another Gloam account.";
  }
  if (code === "same_account") return "That's this private account. Paste the wallet you connect on Starknet Quest.";
  if (code === "bad_signature") return "This account couldn't sign the link. Reload the page and try again.";
  if (status === 429) return "Too many requests. Try again in a little while.";
  if (status === 404) return "Linking for Starknet Quest isn't open yet.";
  return "Gloam couldn't save the link. Try again shortly.";
}

export function StarknetQuestCard() {
  const sn = useStarknet();
  const [wallet, setWallet] = useState("");
  const [shown, setShown] = useState<Shown>({ kind: "idle" });
  const account = sn?.address ?? null;
  const engine = sn?.quest ?? null;
  if (!STARKNET_QUEST_ON || !account || !engine) return null;

  const linked = shown.kind === "linked" && shown.account === account ? shown : null;
  const linking = shown.kind === "linking";
  const self = isStarkAddress(wallet) && BigInt(wallet) === BigInt(account);
  const stop = !isStarkAddress(wallet) ? "Enter a Starknet wallet" : self ? "That's this private account" : null;

  async function onLink(e: FormEvent) {
    e.preventDefault();
    if (stop || linking || !engine || !account) return;
    setShown({ kind: "linking" });
    try {
      const body = await engine.sign(wallet);
      const res = await fetch(LINK_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
      const out = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; taken?: string; linked?: string } | null;
      if (res.ok && out?.ok) setShown({ kind: "linked", wallet: body.wallet, account });
      else setShown({ kind: "error", message: refusal(res.status, out) });
    } catch {
      setShown({ kind: "error", message: "Gloam couldn't save the link. Try again shortly." });
    }
  }

  return (
    <section className="gl-card max-w-[720px] p-5 sm:p-7" aria-labelledby="sn-quest-title">
      <h2 id="sn-quest-title" className="t-title text-foreground">
        Starknet Quest
      </h2>
      <p className="mt-1.5 max-w-[56ch] text-[14px] leading-relaxed text-mute">
        Doing the Gloam quest on Starknet Quest? Paste the Starknet wallet you use there to link it to this account.
      </p>
      {linked ? (
        <p role="status" className="tnum mt-5 rounded-[16px] bg-surface px-4 py-3 text-[14px] text-foreground">
          Linked to {shortStark(linked.wallet)}
        </p>
      ) : (
        <form onSubmit={(e) => void onLink(e)} noValidate className="mt-5">
          <StarknetAddressField
            label="Your Starknet Quest wallet"
            value={wallet}
            onChange={(v) => {
              setWallet(v);
              if (shown.kind === "error") setShown({ kind: "idle" });
            }}
            placeholder="0x..."
            disabled={linking}
          />
          <button type="submit" aria-busy={linking || undefined} disabled={!linking && Boolean(stop)} className="btn btn-ink btn-lg btn-block mt-5">
            {linking ? (
              <>
                <Spinner />
                <span className="truncate">Linking</span>
              </>
            ) : (
              (stop ?? "Link")
            )}
          </button>
          {shown.kind === "error" && (
            <p role="alert" className="mt-4 break-words rounded-xl bg-danger-soft px-4 py-3 text-[13.5px] leading-relaxed text-danger">
              {shown.message}
            </p>
          )}
        </form>
      )}
      <p className="mt-4 text-[12.5px] leading-relaxed text-mute">Gloam keeps this link only to check the quest. It is never put on chain.</p>
    </section>
  );
}
