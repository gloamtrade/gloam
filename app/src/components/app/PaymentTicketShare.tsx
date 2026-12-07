"use client";

/**
 * Share a Gloam payment ticket, not a wallet address.
 * QR is generated locally so the ticket never hits a third-party API.
 *
 * Two shapes:
 *
 *  - A claim link: the QR (of the link), the code, then Copy link, Copy code
 *    and Share (Download where the browser cannot share), and one short line.
 *    The code on screen is exactly what Copy code copies (lib/claimLink
 *    claimShareTexts), and a button says Copied only once the clipboard holds
 *    it (lib/copyText). `stacked` is the success dialog's form: no tile, the QR
 *    above, small enough that the dialog fits a phone screen without scrolling.
 *  - A Gloam address (`gloamr2.` or `gloamr1.`): the parent already shows the address and its
 *    copy button, so this adds the scannable QR plus download and share.
 */

import { useEffect, useState } from "react";
import { useNetwork } from "@/components/app/NetworkProvider";
import { claimShareTexts } from "@/lib/claimLink";
import { copyText } from "@/lib/copyText";
import { qrErrorCorrection, qrIsDense } from "@/lib/qrFit";
import { isReceiveTag } from "@/lib/receiveTag";

/** A code longer than this (a locked one) shows its first lines; Copy code still copies all of it. */
const CODE_SHOWN_WHOLE = 96;

export function PaymentTicketShare({
  code,
  amountLabel,
  shareLabel,
  locked,
  stacked = false,
  onSaved,
}: {
  code: string;
  /** The amount as shown, two places ("12.50 USDG"). */
  amountLabel?: string | null;
  /** The amount with every unit, for the text it is shared with and the file name; amountLabel when not given. */
  shareLabel?: string | null;
  locked: boolean;
  /** QR above the text, for narrow spots like the success dialog. */
  stacked?: boolean;
  /** Called once the code is copied, downloaded or shared. */
  onSaved?: () => void;
}) {
  const sharedAmount = shareLabel ?? amountLabel;
  // The button that just worked, for its "Copied" or "Shared".
  const [done, setDone] = useState<"link" | "code" | "shared" | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  // The QR made for one text; a QR for an earlier code never shows for a new one.
  const [qr, setQr] = useState<{ text: string; url: string | null; error: string | null } | null>(null);
  const { networkKey } = useNetwork();
  const isAddress = isReceiveTag(code);
  const origin = typeof window === "undefined" ? "https://www.gloam.trade" : window.location.origin;
  // The link opens the claim page; the code is the short gloam3 form when the
  // payment has a short link (the same body), else the full code.
  const texts = isAddress ? null : claimShareTexts(code, networkKey, origin);
  const link = texts?.link ?? null;
  const shown = texts?.code ?? code;

  const qrText = link ?? shown;
  // A post-quantum address is long: its code shows larger (lib/qrFit).
  const dense = qrIsDense(qrText);
  const qrDataUrl = qr?.text === qrText ? qr.url : null;
  const qrError = qr?.text === qrText ? qr.error : null;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const QR = await import("qrcode");
        const url = await QR.toDataURL(qrText, {
          margin: 2,
          width: qrIsDense(qrText) ? 744 : 240,
          errorCorrectionLevel: qrErrorCorrection(qrText),
          color: { dark: "#0a0a0a", light: "#ffffff" },
        });
        if (!cancelled) setQr({ text: qrText, url, error: null });
      } catch {
        if (!cancelled) {
          setQr({ text: qrText, url: null, error: "QR code not available. Copy the link instead." });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [qrText]);

  function flash(what: "link" | "code" | "shared") {
    setDone(what);
    window.setTimeout(() => setDone((d) => (d === what ? null : d)), 2000);
  }

  async function copyOut(text: string, what: "link" | "code") {
    const ok = await copyText(text);
    setCopyFailed(!ok);
    if (!ok) return;
    onSaved?.();
    flash(what);
  }

  function downloadTxt() {
    const blob = new Blob([isAddress ? code : `${link}\n\n${shown}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gloam-ticket-${sharedAmount?.replace(/\s/g, "") ?? "pay"}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    onSaved?.();
  }

  async function nativeShare() {
    if (!navigator.share) return;
    try {
      await navigator.share({
        title: "Gloam payment",
        text: isAddress
          ? `My Gloam address. Paste it in Gloam under Pay privately to send me money.\n\n${code}`
          : locked
          ? `I sent you a private payment on Gloam${sharedAmount ? ` (${sharedAmount})` : ""}. It's locked: I'll send you the phrase separately. Tap to claim it:\n\n${link}`
          : `I sent you a private payment on Gloam${sharedAmount ? ` (${sharedAmount})` : ""}. Tap to claim it:\n\n${link}`,
      });
      onSaved?.();
      flash("shared");
    } catch {
      /* user cancelled */
    }
  }

  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const qrBlock = qrDataUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={qrDataUrl}
      alt={isAddress ? "QR code for your Gloam address" : "QR code for this claim link"}
      width={dense ? 248 : 136}
      height={dense ? 248 : 136}
      className={`gl-sheet-qr shrink-0 rounded-[14px] shadow-card ${dense ? "gl-qr-dense h-[248px] w-[248px]" : "h-[136px] w-[136px]"}`}
    />
  ) : (
    <div
      className={`gl-sheet-qr grid shrink-0 place-items-center rounded-[14px] bg-panel px-3 text-center text-[11px] leading-snug text-mute ${dense ? "gl-qr-dense h-[248px] w-[248px]" : "h-[136px] w-[136px]"}`}
    >
      {qrError ?? "Making QR…"}
    </div>
  );

  if (isAddress) {
    return (
      <div className="gl-tile p-[16px] sm:p-5">
        <div className="flex gap-5 max-sm:flex-col max-sm:items-center">
          {qrBlock}
          <div className="min-w-0 flex-1 max-sm:w-full">
            <p className="text-[15px] font-medium text-foreground">Scan to pay privately</p>
            <p className="mt-1 text-[13px] leading-relaxed text-mute">
              Anyone on Gloam can scan this to pay you privately. It is not a public wallet address.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={downloadTxt} className="btn btn-ghost btn-sm">
                Download
              </button>
              {canShare && (
                <button type="button" onClick={() => void nativeShare()} className="btn btn-ghost btn-sm">
                  {done === "shared" ? "Shared" : "Share"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const note = locked ? "Locked. Send the phrase to them separately." : "Anyone with the link can claim it, like cash.";

  const codeLine = (
    <p
      className={`tnum select-all break-all rounded-xl px-3 py-2 text-left text-[12.5px] leading-[1.5] text-soft ${
        stacked ? "bg-surface" : "bg-panel"
      }`}
      aria-label="Claim code"
    >
      {/* The clamp on the text, not the box, so no fourth line shows in the padding. */}
      <span className={shown.length > CODE_SHOWN_WHOLE ? "line-clamp-3" : undefined}>{shown}</span>
    </p>
  );

  // Three buttons on one row on a phone: less padding inside each.
  const pad = stacked ? "px-2" : "max-sm:px-2";
  const actions = (
    <div className={stacked ? "grid grid-cols-3 gap-2" : "flex flex-wrap gap-2 max-sm:grid max-sm:grid-cols-3"}>
      <button
        type="button"
        onClick={() => void copyOut(link!, "link")}
        className={`btn btn-ink btn-sm ${pad}`}
        aria-live="polite"
      >
        {done === "link" ? "Copied" : "Copy link"}
      </button>
      <button
        type="button"
        onClick={() => void copyOut(shown, "code")}
        className={`btn btn-ghost btn-sm ${pad}`}
        aria-live="polite"
      >
        {done === "code" ? "Copied" : "Copy code"}
      </button>
      {canShare ? (
        <button type="button" onClick={() => void nativeShare()} className={`btn btn-ghost btn-sm ${pad}`}>
          {done === "shared" ? "Shared" : "Share"}
        </button>
      ) : (
        <button type="button" onClick={downloadTxt} className={`btn btn-ghost btn-sm ${pad}`}>
          Download
        </button>
      )}
    </div>
  );

  const line = copyFailed ? (
    <p role="alert" className="text-[12.5px] leading-snug text-danger">
      Could not copy. Select the code and copy it.
    </p>
  ) : (
    <p className="text-[12.5px] leading-snug text-mute">{note}</p>
  );

  if (stacked) {
    return (
      <div className="flex flex-col items-center gap-3">
        {qrBlock}
        <div className="w-full min-w-0 space-y-3 text-center">
          {codeLine}
          {actions}
          {line}
        </div>
      </div>
    );
  }

  return (
    <div className="gl-tile p-[16px] sm:p-5">
      <div className="flex gap-5 max-sm:flex-col max-sm:items-center">
        {qrBlock}
        <div className="min-w-0 flex-1 space-y-3 max-sm:w-full">
          <p className="text-[15px] font-medium text-foreground">
            Claim link ready
            {amountLabel ? <span className="tnum font-normal text-mute">, {amountLabel}</span> : null}
          </p>
          {codeLine}
          {actions}
          {line}
        </div>
      </div>
    </div>
  );
}
