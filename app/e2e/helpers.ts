import { writeFileSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";

/** The widths the brief names: small and large phones, foldables, iPad portrait and split view, iPad landscape, desktop. */
export const WIDTHS = [320, 360, 390, 430, 600, 768, 820, 1024, 1440] as const;

/** A height that goes with each width (the device it stands for), so fixed bars sit where they would. */
export const HEIGHT: Record<number, number> = {
  320: 640,
  360: 780,
  390: 844,
  430: 932,
  600: 960,
  768: 1024,
  820: 1180,
  1024: 768,
  1440: 900,
};

/**
 * A claim link on Robinhood Chain testnet for 0.25 ETH with a note. Its
 * secret is made up and nothing was ever paid into it: the page only reads
 * the link, it never claims.
 */
export const CLAIM_FIXTURE = "/c#17V7jT7AaS1OaPwOzZq5VFK0XrBRIvNJHuSVcVYWhlS2qXnLxVzli0eYvr1uHncpnw8fl";

/** One instant for screenshots, so the demo's dates read the same on every run. */
export const FIXED_NOW = new Date("2026-12-07T12:00:00Z");

/**
 * How every page here is opened: once its HTML is parsed, with settle() doing the rest. WebKit can
 * leave a page at readyState "interactive" for good when the page before it was left mid-fetch
 * (a test reloading pages back to back; with a moment between loads, or a fresh tab, it never
 * happens), so a navigation never waits on the load event alone.
 */
export const LOADED = { waitUntil: "domcontentloaded" } as const;

/**
 * Demo mode for this tab (lib/demoFlag): a pretend funded wallet whose every
 * action plays back in the browser. Nothing is signed or sent. The demo's
 * balances are on the testnets, so the network is set to one.
 */
export async function startDemo(page: Page, network = "robinhood") {
  await page.goto("/app?demo=1", LOADED);
  await page.waitForFunction(() => sessionStorage.getItem("gloam_demo") === "1");
  // the app hides ?demo=1 once read; until then a reload (the dev server's, after compiling) can still land
  await page.waitForURL((u) => !u.searchParams.has("demo"));
  await settle(page, 500);
  await page.evaluate((n) => localStorage.setItem("gloam.network", n), network);
}

/**
 * Parsed, the load event (briefly, see LOADED), every font in use loaded, and a moment for layout
 * effects (FitText, sheets) to settle. Fonts are read one by one: document.fonts.ready waits for
 * the load event too, so on a stuck WebKit page it never comes.
 */
export async function settle(page: Page, ms = 700) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForLoadState("load", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForFunction(() => [...document.fonts].every((f) => f.status !== "loading"), undefined, { timeout: 15_000 });
  await page.waitForTimeout(ms);
}

export type Audit = {
  /** How far the page scrolls sideways (0 when it doesn't). */
  overflowPx: number;
  /** Visible elements that reach past the screen's edge outside any scroller. */
  offenders: string[];
  /** Amounts, fees and shares cut off by their box. */
  clipped: string[];
  /** Buttons, links and fields that something else sits on, so a tap at their centre misses them. */
  blocked: string[];
};

/**
 * Reads the page as it is: sideways scroll, anything past the screen's edges,
 * and numbers cut by their box. An element inside a scroller or clipper is
 * that container's business, and is judged by the container instead.
 */
export function audit(page: Page): Promise<Audit> {
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const label = (e: Element) => {
      const cls = (e.getAttribute("class") ?? "").split(/\s+/).filter(Boolean).slice(0, 4).join(".");
      const text = ((e as HTMLElement).innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
      return `${e.tagName.toLowerCase()}${cls ? "." + cls : ""} "${text}"`;
    };
    const inContainer = (e: Element) => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };
    // Hidden, or kept for screen readers only (a 1px box clipped to nothing).
    const shown = (e: Element) => {
      if (e.closest("[hidden], nextjs-portal")) return false;
      const s = getComputedStyle(e);
      if (s.clipPath === "inset(50%)" || s.clip === "rect(0px, 0px, 0px, 0px)") return false;
      return s.display !== "none" && s.visibility !== "hidden" && s.opacity !== "0";
    };
    // An amount, fee or share as people read it: "0.25 ETH", "$12", "25%", "1,234.56 USDG".
    // The number stands on its own, so the tail of an address ("…x9Wd") is not one.
    const MONEY = /(\$\s?\d|(?<![\w.])\d[\d,]*(\.\d+)?\s?(%|[A-Z][A-Za-z]{1,6}\b))/;
    // The element's own text, not its children's (a card whose glow spills past it is not cut text).
    const ownText = (e: Element) =>
      [...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? "").join("").trim();
    const offenders: string[] = [];
    const clipped: string[] = [];
    for (const e of document.body.querySelectorAll("*")) {
      if (!shown(e)) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if ((r.right > W + 1 || r.left < -1) && !inContainer(e)) {
        offenders.push(`${label(e)} [${Math.round(r.left)}..${Math.round(r.right)} of ${W}]`);
      }
      const s = getComputedStyle(e);
      const cuts = s.textOverflow === "ellipsis" || /hidden|clip/.test(s.overflowX);
      if (cuts && e.scrollWidth > e.clientWidth + 1) {
        // An amount line is judged whole (its symbol may sit in a child span).
        const own = ownText(e);
        const text = ((e as HTMLElement).innerText ?? "").trim();
        if (own && MONEY.test(own + " " + text)) clipped.push(label(e));
      }
    }
    // Every control, scrolled to the middle of the screen the way a thumb would, must be what a tap
    // at its centre lands on. The cookie notice (answered in its own test) and the dev server's
    // badge are left out. With a modal open, the page behind it is meant to be out of reach, so
    // only the modal's own controls are checked.
    const blocked: string[] = [];
    const sx = window.scrollX;
    const sy = window.scrollY;
    const modal = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], dialog[open]')].find(shown);
    const controls = [
      ...(modal ?? document.body).querySelectorAll<HTMLElement>(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="switch"], [role="tab"]',
      ),
    ].filter((e) => {
      if (!shown(e) || e.closest('[aria-hidden="true"], [inert], .gl-cookie')) return false;
      const r = e.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4;
    });
    for (const e of controls) {
      e.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      const r = e.getBoundingClientRect();
      // still off screen once scrolled to: placed there on purpose until focused ("Skip to content")
      if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
      const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 1), window.innerHeight - 1);
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === e || e.contains(hit) || hit.contains(e)) continue;
      if (hit.closest(".gl-cookie, nextjs-portal")) continue;
      if (hit instanceof HTMLLabelElement && hit.htmlFor === e.id) continue;
      blocked.push(`${label(e)} under ${label(hit)}`);
    }
    window.scrollTo({ left: sx, top: sy, behavior: "instant" });
    return {
      overflowPx: Math.max(0, document.documentElement.scrollWidth - W),
      offenders: offenders.slice(0, 12),
      clipped: clipped.slice(0, 12),
      blocked: blocked.slice(0, 12),
    };
  });
}

/**
 * Whether each element matching `selector` (the visible ones) can be reached:
 * its centre, once it is on screen, hits it and not a fixed bar, banner or
 * sheet laid over it. `scroll` says how it is brought on screen: "nearest" is
 * what focus and the keyboard's Next do, "center" what a hand scroll does.
 */
export function covered(page: Page, selector: string, scroll: "nearest" | "center" = "center") {
  return page.evaluate(
    ([sel, how]) => {
      const out: string[] = [];
      const els = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
      });
      for (const e of els) {
        e.scrollIntoView({ block: how as ScrollLogicalPosition, inline: "nearest", behavior: "instant" });
        const r = e.getBoundingClientRect();
        const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
        const ys = [r.top + 4, r.top + r.height / 2, r.bottom - 4];
        for (const y of ys) {
          if (y < 0 || y > window.innerHeight) {
            out.push(`${e.tagName.toLowerCase()} "${e.innerText.trim().slice(0, 30)}" off screen at y=${Math.round(y)}`);
            break;
          }
          const hit = document.elementFromPoint(x, y);
          // The dev server's own badge is not part of the app.
          if (hit?.closest("nextjs-portal")) continue;
          if (hit && hit !== e && !e.contains(hit) && !(hit instanceof HTMLLabelElement && hit.htmlFor === e.id)) {
            const by = hit.closest("nav, header, [role=dialog], .gl-cookie, .gl-tabbar") ?? hit;
            out.push(
              `${e.tagName.toLowerCase()} "${(e.innerText || e.getAttribute("aria-label") || e.id).trim().slice(0, 30)}" under ${by.tagName.toLowerCase()}.${(by.getAttribute("class") ?? "").split(/\s+/).slice(0, 2).join(".")}`,
            );
            break;
          }
        }
      }
      return out;
    },
    [selector, scroll] as const,
  );
}

/**
 * 200% text: every element's type set to twice its size, the way a phone's
 * largest text setting or a reader's browser text size does it, with the
 * layout's boxes left as they are. Lines that fit themselves (FitText) are
 * left to do that.
 */
export async function doubleText(page: Page) {
  await page.evaluate(() => {
    const sizes: [HTMLElement, number][] = [];
    for (const e of document.querySelectorAll<HTMLElement>("body *")) {
      if (e.closest("[data-fit-text]")) continue;
      sizes.push([e, parseFloat(getComputedStyle(e).fontSize)]);
    }
    for (const [e, px] of sizes) e.style.setProperty("font-size", `${px * 2}px`, "important");
  });
  await page.waitForTimeout(400);
}

/** Saves one row of the pass/fail matrix next to the test's output. */
export function record(info: TestInfo, rows: unknown[]) {
  writeFileSync(info.outputPath("matrix.json"), JSON.stringify({ project: info.project.name, title: info.title, rows }, null, 2));
}
