import { expect, test, type Page } from "@playwright/test";
import { CLAIM_FIXTURE, HEIGHT, WIDTHS, audit, record, settle, startDemo, LOADED } from "./helpers";

/*
 * Every screen at every width the brief names, in Chromium and WebKit: the
 * page never scrolls sideways, nothing reaches past the screen's edge, no
 * amount, fee or share is cut by its box, and nothing sits on a button, link or
 * field. App screens run in demo mode
 * (simulated: nothing is signed or sent).
 */

type Screen = {
  name: string;
  path: string;
  demo?: boolean;
  /** Puts the screen in the state worth checking (a filled form) after it loads. */
  prepare?: (page: Page) => Promise<void>;
};

const SCREENS: Screen[] = [
  { name: "home page", path: "/" },
  { name: "claim link", path: CLAIM_FIXTURE },
  { name: "app home", path: "/app", demo: true },
  { name: "pay", path: "/app/vault?tab=move", demo: true },
  {
    name: "pay, filled",
    path: "/app/vault?tab=move",
    demo: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Yomi" }).click();
      await page.fill("#pay-amt", "1234567.89");
    },
  },
  {
    name: "pay to a public wallet",
    path: "/app/vault?tab=move",
    demo: true,
    prepare: async (page) => {
      await page.fill("#recv-tag", "0x1111111111111111111111111111111111111111");
    },
  },
  { name: "receive", path: "/app/vault?tab=move&mode=receive", demo: true },
  { name: "cash out", path: "/app/vault?tab=move&mode=cashout", demo: true },
  { name: "add funds", path: "/app/vault?tab=shield", demo: true },
  { name: "swap", path: "/app/vault?tab=swap", demo: true },
  { name: "trade", path: "/app/vault?tab=trade", demo: true },
  { name: "public send", path: "/app/vault?tab=send", demo: true },
  { name: "agent top-ups", path: "/app/vault?tab=topups", demo: true },
  { name: "payroll", path: "/app/payroll", demo: true },
  { name: "settings", path: "/app/settings", demo: true },
];

for (const screen of SCREENS) {
  test(`${screen.name} fits every width${screen.demo ? " (demo, simulated)" : ""}`, async ({ page }, info) => {
    // nine page loads, each compiled on first visit by the dev server
    test.setTimeout(360_000);
    if (screen.demo) await startDemo(page);
    const rows = [];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: HEIGHT[width] });
      await page.goto(screen.path, LOADED);
      await settle(page);
      if (screen.prepare) {
        await screen.prepare(page);
        await settle(page, 400);
      }
      const a = await audit(page);
      const pass = a.overflowPx === 0 && a.offenders.length === 0 && a.clipped.length === 0 && a.blocked.length === 0;
      rows.push({ screen: screen.name, width, pass, ...a });
      expect.soft(a.overflowPx, `${screen.name} at ${width}px scrolls sideways`).toBe(0);
      expect.soft(a.offenders, `${screen.name} at ${width}px: past the screen's edge`).toEqual([]);
      expect.soft(a.clipped, `${screen.name} at ${width}px: numbers cut off`).toEqual([]);
      expect.soft(a.blocked, `${screen.name} at ${width}px: controls something else sits on`).toEqual([]);
    }
    record(info, rows);
  });
}
