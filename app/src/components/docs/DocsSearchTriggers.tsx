"use client";

/**
 * The docs search's buttons and keyboard shortcut. They load with every docs
 * page; the index and the palette (DocsSearch) load apart from the page and
 * open when asked (DocsTopBar).
 */
import { useEffect } from "react";
import { Kbd, SearchIcon, useIsMac } from "./docsUi";

export function SearchField({
  onOpen,
  hint = true,
  className = "",
}: {
  onOpen: () => void;
  /** Show the ⌘K / Ctrl K chip (off in the touch sheet). */
  hint?: boolean;
  className?: string;
}) {
  const mac = useIsMac();
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Search the docs"
      aria-haspopup="dialog"
      className={`group flex h-10 w-full items-center gap-2.5 rounded-xl border border-transparent bg-surface pl-3.5 pr-2 text-left text-[14px] text-faint transition-colors hover:border-line-strong hover:bg-panel ${className}`}
    >
      <SearchIcon className="shrink-0 text-mute" />
      <span className="min-w-0 flex-1 truncate">Search the docs</span>
      {hint && <Kbd>{mac ? "⌘K" : "Ctrl K"}</Kbd>}
    </button>
  );
}

export function SearchIconButton({ onOpen, className = "" }: { onOpen: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Search the docs"
      aria-haspopup="dialog"
      className={`grid h-10 w-10 place-items-center rounded-full text-foreground transition-colors hover:bg-surface ${className}`}
    >
      <SearchIcon size={18} />
    </button>
  );
}

/** ⌘K / Ctrl K toggles, "/" opens (when not typing somewhere). */
export function useSearchShortcut(toggle: () => void, open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggle();
        return;
      }
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, open]);
}
