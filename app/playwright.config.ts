import { defineConfig, devices } from "@playwright/test";

/*
 * Layout checks for phones, tablets and desktops (e2e/). Nothing here signs,
 * proves or sends: the app pages run in demo mode (?demo=1, lib/demo), where
 * every payment plays back in the browser, and only on a local dev server.
 *
 *   pnpm --dir app e2e                 runs everything against localhost:3121
 *   E2E_BASE_URL=http://localhost:3000 pnpm --dir app e2e
 *   pnpm --dir app e2e --update-snapshots   after an intended visual change
 *
 * With no server on the port, Playwright starts one, with the testnets shown:
 * the demo's balances live on the testnets. A dev server compiles each route on
 * its first visit and can hot-reload open pages while it does; for a run that
 * counts, build first and test the production server instead:
 *
 *   NEXT_PUBLIC_SHOW_TESTNETS=1 pnpm --dir app build
 *   E2E_PROD=1 E2E_PORT=3131 pnpm --dir app e2e
 */

const PORT = Number(process.env.E2E_PORT ?? 3121);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled", caret: "hide" },
  },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  // the dev server compiles each route on its first visit and can reload the page while it does: one retry there, reported as flaky; none against a production build
  retries: process.env.E2E_PROD === "1" ? 0 : 1,
  reporter: [["list"], ["json", { outputFile: "test-results/report.json" }]],
  use: {
    baseURL: BASE_URL,
    contextOptions: { reducedMotion: "reduce" },
    colorScheme: "light",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: process.env.E2E_PROD === "1" ? `node node_modules/next/dist/bin/next start --port ${PORT}` : `node node_modules/next/dist/bin/next dev --port ${PORT} --webpack`,
        url: BASE_URL,
        reuseExistingServer: true,
        timeout: 180_000,
        env: { NEXT_PUBLIC_SHOW_TESTNETS: "1" },
      },
});
