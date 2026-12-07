import { expect, test, type Page } from "@playwright/test";
import { HEIGHT, covered, record, settle, startDemo, LOADED } from "./helpers";

/*
 * Layers that share the bottom of a phone: the cookie notice, the tab bar,
 * the phone menu, and the keyboard over a money step. Each one has to leave
 * the others' buttons reachable. (The email, Google and passkey sign-in sheet
 * only exists with the production sign-in keys, so it is not tested here:
 * locally Connect goes straight to a browser wallet.)
 */

test.describe("cookie notice, tab bar and phone menu", () => {
  for (const width of [320, 390, 768]) {
    test(`do not cover each other at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: HEIGHT[width] });
      await page.goto("/app", LOADED);
      await settle(page, 1200);
      const banner = page.locator("#gl-cookie");
      await expect(banner).toBeVisible();
      const b = await banner.boundingBox();
      const t = await page.locator(".gl-tabbar").boundingBox();
      expect(b && t && b.y + b.height <= t.y + 1, "the cookie notice sits above the tab bar").toBe(true);
      const bannerButtons = await covered(page, "#gl-cookie button, #gl-cookie a");
      const tabs = await covered(page, ".gl-tabbar a");
      expect.soft(bannerButtons, "cookie notice buttons").toEqual([]);
      expect.soft(tabs, "tab bar").toEqual([]);

      // The menu's every link, down to the last, can be reached with the notice still unanswered.
      await page.getByRole("button", { name: "Open menu" }).click();
      const menu = page.locator(".gl-mobilebar > div.overflow-y-auto");
      await expect(menu).toBeVisible();
      await page.waitForTimeout(300);
      const m = await menu.boundingBox();
      expect(m && m.x >= -1 && m.x + m.width <= width + 1, "the menu fits the screen's width").toBe(true);
      const menuLinks = await covered(page, ".gl-mobilebar > div.overflow-y-auto a", "nearest");
      expect.soft(menuLinks, "menu links").toEqual([]);

      await page.getByRole("button", { name: "Close menu" }).click();
      await expect(banner, "the notice comes back once the menu closes").toBeVisible();
      record(info, [{ check: "overlap", width, bannerButtons, tabs, menuLinks }]);
    });
  }
});

/*
 * The keyboard over a money step (simulated). A phone's keyboard takes about
 * 260px (a 320px phone) to 336px (a 390px one) off the screen's height; the
 * page is given only what is left, the way a browser that resizes for the
 * keyboard does, with the tab bar still showing. The amount field, once
 * focused, and the step's main button, reached with the keyboard's Next or
 * Tab, must each come fully into view and not sit under the tab bar or the
 * header.
 */
type Step = { name: string; path: string; field: string; prepare?: (page: Page) => Promise<void> };

const STEPS: Step[] = [
  { name: "pay", path: "/app/vault?tab=move", field: "#pay-amt", prepare: (page) => page.getByRole("button", { name: "Yomi" }).click() },
  { name: "cash out", path: "/app/vault?tab=move&mode=cashout", field: 'main input[inputmode="decimal"]' },
  { name: "add funds", path: "/app/vault?tab=shield", field: 'main input[inputmode="decimal"]' },
];

for (const [width, height, keyboard] of [
  [320, 640, 260],
  [390, 844, 336],
] as const) {
  for (const step of STEPS) {
    test(`${step.name} works with the keyboard open at ${width}px (demo, simulated)`, async ({ page }, info) => {
      await startDemo(page);
      await page.setViewportSize({ width, height: height - keyboard });
      await page.goto(step.path, LOADED);
      await settle(page, 1200);
      if (step.prepare) await step.prepare(page);
      const field = page.locator(step.field).first();
      await field.focus();
      await page.waitForTimeout(300);
      const fieldHidden = await covered(page, step.field, "nearest");
      await field.fill("1");
      await page.waitForTimeout(300);
      const buttonHidden = await covered(page, "main .btn-block", "nearest");
      expect.soft(fieldHidden, `${step.name}: the amount field`).toEqual([]);
      expect.soft(buttonHidden, `${step.name}: the main button`).toEqual([]);
      record(info, [{ check: "keyboard", step: step.name, width, fieldHidden, buttonHidden }]);
    });
  }
}
