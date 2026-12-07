import { expect, test, type Page } from "@playwright/test";
import { CLAIM_FIXTURE, audit, doubleText, record, settle, startDemo, LOADED } from "./helpers";

/*
 * The main screens with every line of text at twice its size (a phone's
 * largest text setting, a reader's browser text size), the layout's boxes as
 * they are. Nothing may scroll sideways or reach past the screen's edge, and
 * no amount may be cut. App screens run in demo mode (simulated).
 */

const SCREENS: { name: string; path: string; demo?: boolean; prepare?: (page: Page) => Promise<void> }[] = [
  { name: "home page", path: "/" },
  { name: "claim link", path: CLAIM_FIXTURE },
  { name: "app home", path: "/app", demo: true },
  {
    name: "pay, filled",
    path: "/app/vault?tab=move",
    demo: true,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Yomi" }).click();
      await page.fill("#pay-amt", "1234.56");
    },
  },
  { name: "receive", path: "/app/vault?tab=move&mode=receive", demo: true },
  { name: "cash out", path: "/app/vault?tab=move&mode=cashout", demo: true },
  { name: "add funds", path: "/app/vault?tab=shield", demo: true },
];

for (const width of [390, 1024]) {
  for (const screen of SCREENS) {
    test(`${screen.name} at 200% text, ${width}px${screen.demo ? " (demo, simulated)" : ""}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 768 });
      if (screen.demo) await startDemo(page);
      await page.goto(screen.path, LOADED);
      await settle(page, 1200);
      if (screen.prepare) await screen.prepare(page);
      await doubleText(page);
      const a = await audit(page);
      record(info, [{ check: "text-200", screen: screen.name, width, pass: a.overflowPx === 0 && !a.offenders.length && !a.clipped.length && !a.blocked.length, ...a }]);
      expect.soft(a.overflowPx, "scrolls sideways").toBe(0);
      expect.soft(a.offenders, "past the screen's edge").toEqual([]);
      expect.soft(a.clipped, "numbers cut off").toEqual([]);
      expect.soft(a.blocked, "controls something else sits on").toEqual([]);
    });
  }
}
