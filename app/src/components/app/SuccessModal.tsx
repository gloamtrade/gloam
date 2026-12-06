"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useModalFocus } from "@/hooks/useModalFocus";
import { createPortal } from "react-dom";
import Link from "next/link";
import { motion, useReducedMotion } from "framer-motion";
import { SealedField } from "@/components/ui/SealedField";

const noopSubscribe = () => () => {};

/** primaryHref in a compact dialog: a quiet link under the close button. */
const QUIET_LINK = "mt-3 inline-block text-[13px] text-mute underline-offset-4 hover:text-foreground hover:underline";

/** The check, drawn in once. */
function SuccessCheck({ size, weight, still }: { size: number; weight: number; still: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <motion.path
        d="M5 12.5l4.5 4.5L19 7"
        stroke="currentColor"
        strokeWidth={weight}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={still ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{
          duration: 0.45,
          delay: 0.14,
          ease: [0.22, 1, 0.36, 1],
        }}
      />
    </svg>
  );
}

/** "3,346,383.93 CLOAK": the number as the big line, the symbol small beside it. */
function splitAmount(amount: React.ReactNode): React.ReactNode {
  if (typeof amount !== "string") return amount;
  const m = amount.match(/^(.*\d)\s+(\S*[^\d\s.,]\S*)$/);
  if (!m) return amount;
  return (
    <>
      {m[1]} <span className="text-[16px] tracking-normal text-mute">{m[2]}</span>
    </>
  );
}

/**
 * The big amount on one line: a long one (millions of a small token) steps its
 * size down to fit the sheet instead of wrapping.
 */
function FitAmount({ children }: { children: React.ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      const over = el.scrollWidth / el.clientWidth;
      if (over > 1) {
        const size = parseFloat(getComputedStyle(el).fontSize);
        el.style.fontSize = `${Math.max(18, Math.floor((size / over) * 0.98))}px`;
      }
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el.parentElement ?? el);
    return () => watch.disconnect();
  }, [children]);
  return (
    <p
      ref={line}
      className="gl-sheet-amount tnum mt-2 whitespace-nowrap text-[34px] font-light leading-[1.1] tracking-[-0.022em] text-foreground sm:text-[40px]"
    >
      {children}
    </p>
  );
}

/**
 * The receipt itself: one green check, what happened, a line or two under it.
 * SuccessModal puts it in a dialog of its own; a sheet that is already open
 * puts it in place. `logo` sets the check on the token's own mark, and `amount`
 * makes the amount the big line, with the title as its label. `compact` is
 * tighter, for a receipt with a detail to act on (a claim link to save).
 */
export function SuccessReceipt({
  title,
  titleId = "success-title",
  body,
  logo,
  amount,
  detail,
  compact = false,
}: {
  title: string;
  titleId?: string;
  body: React.ReactNode;
  logo?: React.ReactNode;
  amount?: React.ReactNode;
  /** Full-width content under the message (e.g. a claim code to save). */
  detail?: React.ReactNode;
  compact?: boolean;
}) {
  const still = Boolean(useReducedMotion());
  const mark = compact ? "h-12 w-12" : "h-14 w-14";
  return (
    <>
      <motion.div
        className={
          logo
            ? `gl-sheet-mark relative mx-auto ${mark}`
            : `gl-sheet-mark mx-auto grid ${mark} place-items-center rounded-full bg-sealed-soft text-sealed`
        }
        initial={still ? false : { scale: 0.7, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{
          type: "spring",
          stiffness: 420,
          damping: 22,
          delay: 0.04,
        }}
      >
        {logo ? (
          <>
            {logo}
            <span className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full bg-sealed text-panel ring-2 ring-panel">
              <SuccessCheck size={14} weight={2.6} still={still} />
            </span>
          </>
        ) : (
          <SuccessCheck size={compact ? 22 : 26} weight={2} still={still} />
        )}
      </motion.div>

      {amount ? (
        <>
          <h2 id={titleId} className={`${compact ? "mt-4" : "mt-6"} text-[13.5px] font-medium text-sealed`}>
            {title}
          </h2>
          <FitAmount>{splitAmount(amount)}</FitAmount>
        </>
      ) : (
        <>
          <p className={`t-eyebrow ${compact ? "mt-4" : "mt-6"}`}>Confirmed</p>
          <h2
            id={titleId}
            className="mt-2 text-balance text-[28px] font-light leading-[1.12] tracking-[-0.018em] text-foreground"
          >
            {title}
          </h2>
        </>
      )}
      {body != null && body !== false && (
        <div className="mx-auto mt-3 max-w-[34ch] text-[14px] leading-relaxed text-mute">
          {body}
        </div>
      )}
      {detail && <div className={`${compact ? "mt-4" : "mt-5"} text-left`}>{detail}</div>}
    </>
  );
}

/**
 * Success dialog portaled to document.body so AppShell `.rise` transforms
 * cannot pin fixed positioning mid-page. A calm receipt: the sealed field glows
 * in the corner, one green check says it is done.
 */
export function SuccessModal({
  open,
  title,
  body,
  primaryHref,
  primaryLabel,
  onPrimary,
  secondaryLabel = "Done",
  footer,
  detail,
  hold,
  logo,
  amount,
  compact = false,
  onClose,
}: {
  open: boolean;
  title: string;
  body: React.ReactNode;
  /** The token's own mark under the check (see SuccessReceipt). */
  logo?: React.ReactNode;
  /** The amount as the big line, with the title as its label. */
  amount?: React.ReactNode;
  primaryHref?: string;
  primaryLabel?: string;
  /** Run this for the primary button instead of following primaryHref (e.g. copy something). */
  onPrimary?: () => void;
  secondaryLabel?: string;
  /** Optional extra step under the actions (e.g. sharing a private payment). */
  footer?: React.ReactNode;
  /** Full-width content between the message and the buttons (e.g. a claim code to save). */
  detail?: React.ReactNode;
  /** While set, the dialog cannot be closed and the close button shows this instead. */
  hold?: string | null;
  /**
   * For a dialog whose detail is the thing to do (a claim link to save): less
   * space, and primaryHref as a quiet link under the close button, so the
   * detail's own button is the one primary and it all fits a phone screen.
   */
  compact?: boolean;
  onClose: () => void;
}) {
  // nothing closes the dialog while something on it must be done first
  const close = useCallback(() => {
    if (!hold) onClose();
  }, [hold, onClose]);
  const reduce = useReducedMotion();
  // Portals need document.body, so render only on the client.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  const dialog = useRef<HTMLDivElement>(null);
  useModalFocus(dialog, close, { open: open && mounted });

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || !mounted) return null;

  const external =
    primaryHref?.startsWith("http") || primaryHref?.startsWith("https");

  return createPortal(
    <div
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-[200] flex items-center justify-center p-[16px] outline-none sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="success-title"
    >
      <motion.button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        aria-label="Close"
        onClick={close}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
      />
      <motion.div
        className="relative z-[1] w-full max-w-[400px] overflow-hidden rounded-[24px] bg-panel shadow-pop"
        initial={reduce ? false : { opacity: 0, y: 8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
      >
        <SealedField tone="soft" />
        <div
          className={`relative max-h-[min(88dvh,680px)] overflow-y-auto overflow-x-hidden px-6 text-center sm:px-8 sm:pb-8 ${
            compact ? "gl-sheet-compact pb-5 pt-7" : "pb-6 pt-9"
          }`}
        >
          <SuccessReceipt title={title} body={body} detail={detail} logo={logo} amount={amount} compact={compact} />

          {compact ? (
            <>
              <button type="button" onClick={close} disabled={Boolean(hold)} className="btn btn-ghost mt-5 w-full">
                {hold ?? secondaryLabel}
              </button>
              {primaryHref &&
                primaryLabel &&
                (external ? (
                  <a href={primaryHref} target="_blank" rel="noreferrer" className={QUIET_LINK}>
                    {primaryLabel}
                  </a>
                ) : (
                  <Link href={primaryHref} onClick={close} className={QUIET_LINK}>
                    {primaryLabel}
                  </Link>
                ))}
            </>
          ) : (
            <div className="mt-8 flex gap-2 max-sm:flex-col">
              {onPrimary && primaryLabel && (
                <button type="button" onClick={onPrimary} aria-live="polite" className="btn btn-ink sm:flex-1">
                  {primaryLabel}
                </button>
              )}
              {!onPrimary &&
                primaryHref &&
                primaryLabel &&
                (external ? (
                  <a href={primaryHref} target="_blank" rel="noreferrer" className="btn btn-ink sm:flex-1">
                    {primaryLabel}
                  </a>
                ) : (
                  <Link href={primaryHref} onClick={close} className="btn btn-ink sm:flex-1">
                    {primaryLabel}
                  </Link>
                ))}
              <button type="button" onClick={close} disabled={Boolean(hold)} className="btn btn-ghost sm:flex-1">
                {hold ?? secondaryLabel}
              </button>
            </div>
          )}
          {footer && <div className="mt-6 border-t border-line pt-5">{footer}</div>}
        </div>
      </motion.div>
    </div>,
    document.body
  );
}
