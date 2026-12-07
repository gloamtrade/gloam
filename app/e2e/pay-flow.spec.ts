import { expect, test } from "@playwright/test";
import { audit, settle, startDemo, LOADED } from "./helpers";

/*
 * A whole private payment on a 320px phone, the narrowest the app supports,
 * in demo mode (simulated: no proof is made, nothing is signed or sent; the
 * demo plays the payment back in the browser). Every step must fit, the
 * amount must read in full on the receipt, and the balance must drop by it.
 */
test("pay privately on a 320px phone (demo, simulated)", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await startDemo(page);
  const fits = async (step: string) => {
    const a = await audit(page);
    expect.soft(a.overflowPx, `${step}: scrolls sideways`).toBe(0);
    expect.soft(a.offenders, `${step}: past the screen's edge`).toEqual([]);
    expect.soft(a.clipped, `${step}: numbers cut off`).toEqual([]);
    expect.soft(a.blocked, `${step}: controls something else sits on`).toEqual([]);
  };

  await page.goto("/app/vault?tab=move", LOADED);
  await settle(page, 1200);
  await fits("empty form");
  const from = page.locator("main button", { hasText: "USDG" }).first();
  const before = Number(((await from.innerText()).match(/[\d,]+\.\d{2}/)?.[0] ?? "").replace(/,/g, ""));
  expect(before, "a starting balance").toBeGreaterThan(12.5);

  await page.getByRole("button", { name: "Yomi" }).click();
  await expect(page.getByRole("button", { name: "Yomi" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "25%" }).click();
  await expect(page.getByRole("button", { name: "25%" })).toHaveAttribute("aria-pressed", "true");
  await page.fill("#pay-amt", "12.5");
  // a typed amount is no preset: no chip stays picked (there is no Custom chip; the field is where you type)
  await expect(page.getByRole("button", { name: "25%" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Custom" })).toHaveCount(0);
  await fits("filled form");

  const send = page.getByRole("button", { name: "Send privately" });
  await expect(send).toBeEnabled();
  await send.click();

  const receipt = page.getByRole("dialog").filter({ hasText: "Paid privately" });
  await expect(receipt).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await expect(receipt).toContainText("12.50 USDG");
  const box = await receipt.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 320, "the receipt fits the screen").toBe(true);
  await fits("receipt");

  await receipt.getByRole("button", { name: "Done" }).click();
  await expect(receipt).toBeHidden();
  await page.goto("/app/vault?tab=move", LOADED);
  await settle(page, 1200);
  const after = Number(((await page.locator("main button", { hasText: "USDG" }).first().innerText()).match(/[\d,]+\.\d{2}/)?.[0] ?? "").replace(/,/g, ""));
  expect(after, "the balance drops by what was paid").toBeCloseTo(before - 12.5, 2);
});
