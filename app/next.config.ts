import type { NextConfig } from "next";
import path from "node:path";
import {
  CLAIM_PAGE_SOURCES,
  CSP_APP_ENFORCED,
  CSP_CLAIM_ENFORCED,
  CSP_REPORT_ONLY,
  REPORTING_ENDPOINTS,
  embeddedWalletsBuild,
} from "./csp.config.mjs";

/** The status page's own host (app/status). */
const STATUS_HOST = [{ type: "host" as const, value: "status.gloam.trade" }];

/**
 * The bare domain. Phones read /.well-known there with no redirect (Apple follows
 * none), for the app's passkeys and links, so the move to www is made here, around
 * /.well-known, instead of by the domain setting.
 */
const APEX_HOST = [{ type: "host" as const, value: "gloam.trade" }];

/**
 * When this package is the Vercel Root Directory (`app`), keep tracing
 * inside the monorepo without pointing output at a broken `.next` path.
 */
const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, ".."),
  // Compile the workspace SDK from source so there is no build-order dependency
  // (Vercel builds only `app`). @gloamtrade/sdk exports TS source; Next transpiles it.
  transpilePackages: ["@gloamtrade/sdk"],
  // Compile in a worker process that exits before the type check. Next turns this
  // off by default when there is a custom `webpack` hook (below), which left the
  // whole compile's memory held while TypeScript ran: on Vercel's 8 GB build
  // machine a build that could not reuse the cached type check ran out of memory.
  experimental: {
    webpackBuildWorker: true,
  },
  // no "X-Powered-By: Next.js" on responses
  poweredByHeader: false,
  images: {
    formats: ["image/avif", "image/webp"],
  },
  // Every response gets the basics. Framing is refused everywhere but the pitch
  // deck (a static page that may be embedded). On most pages the enforced CSP
  // only covers framing, plugins, <base> and form targets. The fuller policy
  // (script and connect sources, csp.config.mjs) is sent Report-Only first:
  // browsers report what it would block without blocking anything, so wallet
  // connectors, the prover's WebAssembly and analytics keep working while it is
  // checked. Reports go to /api/csp-report (Reporting-Endpoints names it for
  // report-to). The claim, request and verify pages, and /app with Gloam
  // wallets on, enforce their own policy (below).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
        ],
      },
      {
        // A Wallet X-ray page has the wallet in its path. Search engines stay out of
        // the page and its preview image, and nothing it links to learns the address.
        // Not a robots.txt rule: that would stop X's crawler reading the preview card.
        source: "/xray/:wallet+",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        // proving files: a day in the browser and on the CDN. The integrity check
        // revalidates each one (lib/circuitArtifacts), so a regenerated file is still caught.
        source: "/circuits/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        // Aeonik: every page loads it, and the default for files in public/
        // (max-age=0) made each full page load ask for every face again. A week in
        // the browser, then a month served while it checks, so a replaced face
        // reaches everyone within the week.
        source: "/fonts/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }],
      },
      {
        // token, network and partner logos: a day in the browser, like the proving files
        source: "/brand/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/((?!pitch).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          // production only: dev builds evaluate code for hot reload and would flood the console
          ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }] : []),
          ...(process.env.NODE_ENV === "production" ? [{ key: "Reporting-Endpoints", value: REPORTING_ENDPOINTS }] : []),
        ],
      },
      // The pages that read a claim code, a payment request or a proof from the
      // address enforce the claim policy (csp.config.mjs CSP_CLAIM_ENFORCED): a
      // claim code is the payment itself, and any script on the page can read it.
      // Production builds only, Gloam wallets or not. After the framing policy, so
      // it replaces it on these pages.
      ...(process.env.NODE_ENV === "production"
        ? CLAIM_PAGE_SOURCES.map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: CSP_CLAIM_ENFORCED }] }))
        : []),
      // Gloam wallets sign with no prompt: with them on, /app and the partner portal
      // (email sign-in) enforce where scripts, frames, workers and connections may
      // come from (csp.config.mjs). Last, so it replaces the framing-only policy above
      // on these pages.
      ...(process.env.NODE_ENV === "production" && embeddedWalletsBuild()
        ? [
            { source: "/app/:path*", headers: [{ key: "Content-Security-Policy", value: CSP_APP_ENFORCED }] },
            { source: "/partners/dashboard/:path*", headers: [{ key: "Content-Security-Policy", value: CSP_APP_ENFORCED }] },
          ]
        : []),
    ];
  },
  async redirects() {
    return [
      // gloam.trade opens on www, except the files phones read from /.well-known.
      { source: "/:path((?!\\.well-known/).*)", has: APEX_HOST, destination: "https://www.gloam.trade/:path", permanent: true },
      // The sealed trade is retired; its page now lives as a section of Private swaps.
      { source: "/docs/sealed-trade", destination: "/docs/private-swaps#sealed-trade", permanent: true },
      // status.gloam.trade is the status page alone: its root shows it (rewrites, below),
      // and any other page asked for there opens on www. Files the page itself loads,
      // the API and Next's own paths stay.
      { source: "/status", has: STATUS_HOST, destination: "/", permanent: false },
      {
        source:
          "/:path((?!_next/|_vercel/|__nextjs|\\.well-known/|api/|fonts/|brand/|favicon|apple-touch-icon|icon\\.png|manifest\\.webmanifest|robots\\.txt).+)",
        has: STATUS_HOST,
        destination: "https://www.gloam.trade/:path",
        permanent: false,
      },
    ];
  },
  async rewrites() {
    return {
      // before the pages, so the status host's "/" is the status page, not the home page
      beforeFiles: [{ source: "/", has: STATUS_HOST, destination: "/status" }],
      // The pitch deck is one static page in public/pitch.
      afterFiles: [
        { source: "/pitch", destination: "/pitch/index.html" },
        { source: "/pitch/report", destination: "/pitch/report.html" },
      ],
      fallback: [],
    };
  },
  webpack: (config, { webpack }) => {
    // WalletConnect optional deps — silence missing optional modules
    config.externals.push("pino-pretty", "encoding");
    // Two libraries import a module by a computed name: web-worker's Node shim
    // (under snarkjs) and ox's Tempo address miner (worker_threads). Webpack can't
    // follow either and says so on every build; dropping the notice changes nothing
    // in the output. Only these two are dropped, so a new one from anywhere else shows.
    config.ignoreWarnings = [
      ...(config.ignoreWarnings || []),
      {
        module: /node_modules[\\/](web-worker[\\/]cjs[\\/]node\.js|ox[\\/]_esm[\\/]tempo[\\/]internal[\\/]virtualMasterPool\.js)/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
    ];
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    // @gloamtrade/sdk ships NodeNext TS source (".js" import specifiers). Let webpack
    // resolve those to the ".ts" sources when transpiling the workspace package.
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // The SDK has its own viem install (packages/sdk/node_modules), an older
    // version than the app's. Compiled from source, its `import "viem"` put that
    // second copy of viem next to the app's on every page that uses the SDK.
    // Its imports now resolve from the app's node_modules first, so one viem
    // ships; anything the app does not install resolves as before.
    config.module.rules.push({
      test: /[\\/]packages[\\/]sdk[\\/]src[\\/]/,
      resolve: { modules: [path.join(__dirname, "node_modules"), "..."] },
    });
    // Solana Privacy Rings (lib/solanaRings/client): the Poseidon hasher's browser
    // build carries its WASM inline and passes it in, so the `new URL("*.wasm",
    // import.meta.url)` fallback in it never runs. Webpack would still try to bundle
    // that file, which the package does not ship next to the module.
    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp: /^(light_wasm_hasher_bg|hasher_wasm_simd_bg)\.wasm$/,
        contextRegExp: /[\\/]@lightprotocol[\\/]hasher\.rs[\\/]/,
      })
    );
    return config;
  },
};

export default nextConfig;
