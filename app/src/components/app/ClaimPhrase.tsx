"use client";

/**
 * The phrase on a Solana or Starknet claim link (lib/claimLock), in the EVM
 * claim link's words (MoveView's "Phrase (optional)"):
 *
 *  - LockPhraseField: where a link is made. Empty leaves the link unlocked.
 *  - UnlockPhraseField: where a locked link is claimed. The phrase is checked
 *    on this device (lib/claimLock), never sent anywhere.
 */
import { Spinner } from "@/components/ui/Spinner";
import { WRONG_PHRASE } from "@/lib/claimLock";

export { WRONG_PHRASE };

/** The longest phrase a field takes. */
export const PHRASE_MAX = 100;

/** Said once, under the field where a link is made. */
export const LOCK_HINT = "They need the phrase to claim. Gloam doesn't keep it, so send it separately from the link.";

/** Said where a locked link is shown to the person who made it. */
export const LOCKED_SHARE_LINE = "Locked with your phrase. Send the phrase separately from the link.";

/** Said where a link meant to be locked is finished in a new tab (the phrase was never kept). */
export const PHRASE_AGAIN = "This link was to be locked. Enter the phrase again to finish it. Gloam doesn't keep it.";

/** Said where a locked link is opened. */
export const LOCKED_LINE = "This link is locked with a phrase. Ask the person who sent it for the phrase.";

const fieldProps = {
  type: "text",
  autoComplete: "off",
  autoCapitalize: "none",
  autoCorrect: "off",
  spellCheck: false,
  maxLength: PHRASE_MAX,
} as const;

/** `again`: a link meant to be locked, finished later, so the phrase is needed (and said why). */
export function LockPhraseField({ id, value, onChange, disabled, again = false }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean; again?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="text-[13px] text-mute">
        Phrase {!again && <span className="text-faint">(optional)</span>}
      </label>
      <input
        id={id}
        {...fieldProps}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        required={again}
        placeholder="e.g. coffee-tuesday"
        aria-describedby={`${id}-hint`}
        className="gl-input mt-2"
      />
      <p id={`${id}-hint`} className="mt-2 text-[12.5px] leading-relaxed text-mute">
        {again ? PHRASE_AGAIN : LOCK_HINT}
      </p>
    </div>
  );
}

export function UnlockPhraseField({
  id,
  value,
  onChange,
  onUnlock,
  unlocking,
  wrong,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onUnlock: () => void;
  unlocking: boolean;
  /** The last phrase tried didn't open the link. */
  wrong: boolean;
  disabled?: boolean;
}) {
  const empty = !value.trim();
  return (
    <form
      className="mt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!empty && !unlocking) onUnlock();
      }}
    >
      <label htmlFor={id} className="text-[13px] text-mute">
        Phrase
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={id}
          {...fieldProps}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled || unlocking}
          placeholder="Enter the phrase"
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? `${id}-wrong` : undefined}
          className="gl-input min-w-0 flex-1"
        />
        <button type="submit" disabled={disabled || unlocking || empty} aria-busy={unlocking || undefined} className="btn btn-ink shrink-0">
          {unlocking ? (
            <>
              <Spinner />
              Unlocking
            </>
          ) : (
            "Unlock"
          )}
        </button>
      </div>
      {wrong && (
        <p id={`${id}-wrong`} role="alert" className="mt-2 text-[13px] leading-relaxed text-danger">
          {WRONG_PHRASE}
        </p>
      )}
    </form>
  );
}
