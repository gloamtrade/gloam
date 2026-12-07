import { expect, test, type Page } from "@playwright/test";
import { CLAIM_FIXTURE, FIXED_NOW, settle, startDemo, LOADED } from "./helpers";

/*
 * Screenshot baselines for the screens people judge the product by: the home
 * page, the Pay form filled in (what you check before sending), the receipt
 * after paying, and a claim link as its recipient opens it. A change that
 * moves them fails here until the baselines are renewed on purpose
 * (--update-snapshots). App screens are demo mode (simulated).
 *
 * The clock is fixed so the demo's dates read the same on every run, the
 * cookie notice is answered so it doesn't sit over the shot, and the dev
 * server's own badge is masked.
 */

async function prepare(page: Page) {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.addInitScript(() => localStorage.setItem("gloam_cookie_consent", "essential"));
}

const mask = (page: Page) => [page.locator("nextjs-portal")];

for (const width of [390, 1440]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: width < 768 ? 844 : 900 } });

    test("home page", async ({ page }) => {
      await prepare(page);
      await page.goto("/", LOADED);
      await settle(page, 1500);
      await expect(page).toHaveScreenshot(`home-${width}.png`, { mask: mask(page) });
    });

    test("claim link", async ({ page }) => {
      await prepare(page);
      // the page adds its sign-in lines once the relay answers: shoot after that, not before
      const relay = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/relay");
      await page.goto(CLAIM_FIXTURE, LOADED);
      await relay;
      await settle(page, 1500);
      await expect(page.getByText("Lunch, thanks")).toBeVisible();
      await expect(page).toHaveScreenshot(`claim-${width}.png`, { mask: mask(page) });
    });

    test("pay, filled in (demo, simulated)", async ({ page }) => {
      await prepare(page);
      await startDemo(page);
      await page.goto("/app/vault?tab=move", LOADED);
      await settle(page, 1200);
      await page.getByRole("button", { name: "Yomi" }).click();
      await page.fill("#pay-amt", "12.5");
      await page.locator("#pay-amt").blur();
      await page.waitForTimeout(400);
      const form = page.locator("main .gl-card").first();
      await expect(form).toHaveScreenshot(`pay-filled-${width}.png`, { mask: mask(page) });
    });

    test("receipt after paying (demo, simulated)", async ({ page }) => {
      await prepare(page);
      await startDemo(page);
      await page.goto("/app/vault?tab=move", LOADED);
      await settle(page, 1200);
      await page.getByRole("button", { name: "Yomi" }).click();
      await page.fill("#pay-amt", "12.5");
      await page.getByRole("button", { name: "Send privately" }).click();
      const receipt = page.getByRole("dialog").filter({ hasText: "Paid privately" });
      await expect(receipt).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(800);
      // the sheet itself: the page behind it holds a fresh claim link's QR on every run
      await expect(receipt.locator(".shadow-pop").first()).toHaveScreenshot(`receipt-${width}.png`, { mask: mask(page) });
    });
  });
}
