/**
 * Puts `text` on the clipboard and says whether it did.
 *
 * The Clipboard API first. Where a browser has none or refuses it (some wallet
 * in-app browsers, an embedded page, plain http), a hidden field is selected
 * and copied the old way. A button says Copied only when this returns true:
 * a copy that failed in silence left the clipboard holding whatever was there
 * before, which reads as "it copied something else" when it is pasted.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: try the old way below */
  }
  return copyBySelection(text);
}

/** The pre-Clipboard-API copy: select the text in a field no one sees and run the copy command. */
function copyBySelection(text: string): boolean {
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Inside an open dialog, so nothing that keeps focus in the dialog pulls it away mid-copy.
  const host = before?.closest<HTMLElement>('[role="dialog"]') ?? document.body;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  field.tabIndex = -1;
  // 16px keeps iOS from zooming in on focus; off screen, so nothing moves.
  field.style.cssText = "position:fixed;top:0;left:-9999px;width:1px;height:1px;opacity:0;font-size:16px;";
  host.appendChild(field);
  let ok = false;
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    field.remove();
    before?.focus({ preventScroll: true });
  }
  return ok;
}
