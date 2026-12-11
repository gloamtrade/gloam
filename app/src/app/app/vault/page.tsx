import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/app/AppShell";
import { VaultHub } from "@/components/app/VaultHub";
import { VaultShell } from "@/components/app/VaultShell";
import { VAULT_OVERVIEW_LINE, vaultActionFromParams, vaultPageTitle } from "@/lib/vaultNav";

/**
 * Rendered per request (its link previews read the query), so it runs as a function:
 * in Frankfurt, closer to most people using Gloam than the default US East. The page
 * only renders; it reads no store, so nothing it calls is in another region.
 */
export const preferredRegion = "fra1";

const PAID = {
  title: "You've been sent a private payment",
  description: "Open it in Gloam to claim it. Only you will see the amount.",
};

/**
 * A payment request (lib/paymentRequest buildPaymentRequestLink) opens the
 * vault with mode=pay and who and how much in its fragment, which never
 * reaches the server, so its preview only says a payment has been asked for.
 * The app's own links to Pay leave mode out (Send is the default), so
 * mode=pay only comes from a request link.
 */
const REQUEST = {
  title: "Payment request · Gloam",
  description: "You've been asked for a private payment. Open the link to pay privately with Gloam.",
};
const REQUEST_METADATA: Metadata = {
  title: { absolute: REQUEST.title },
  description: REQUEST.description,
  robots: { index: false, follow: false },
  openGraph: {
    ...REQUEST,
    siteName: "Gloam",
    images: [{ url: "/og/payment-request", width: 1200, height: 630, alt: "You have been asked for a private payment on Gloam" }],
  },
  twitter: { card: "summary_large_image", ...REQUEST, images: ["/og/payment-request"] },
};

/**
 * A payment link opens the vault on "receive" with its network named
 * (lib/claimLink appClaimPath) and the payment in its fragment, so its preview
 * in a chat says so, like /claim's. A plain Receive link has no network and
 * keeps the vault card.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const { mode, net } = await searchParams;
  if (mode === "pay") return REQUEST_METADATA;
  if (mode !== "receive" || typeof net !== "string" || !net) {
    const { tab } = await searchParams;
    return { title: vaultPageTitle(typeof tab === "string" ? tab : null, typeof mode === "string" ? mode : null) };
  }
  return {
    title: { absolute: PAID.title },
    description: PAID.description,
    robots: { index: false, follow: false },
    openGraph: { ...PAID, images: [{ url: "/claim/opengraph-image", width: 1200, height: 630, alt: PAID.title }] },
    twitter: { card: "summary_large_image", ...PAID, images: ["/claim/twitter-image"] },
  };
}

/** The overview's shape: the balances card, then the actions. */
function VaultSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the vault">
      <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      <div className="gl-card h-[380px] motion-safe:animate-pulse xl:h-[190px]" />
    </div>
  );
}

/** The header follows the URL (VaultShell); before that is read, the same title from the request. */
export default async function VaultPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab, mode } = await searchParams;
  const t = typeof tab === "string" ? tab : null;
  const m = typeof mode === "string" ? mode : null;
  return (
    <Suspense
      fallback={
        <AppShell title={vaultPageTitle(t, m)} subtitle={vaultActionFromParams(t, m) === null ? VAULT_OVERVIEW_LINE : undefined}>
          <VaultSkeleton />
        </AppShell>
      }
    >
      <VaultShell>
        <Suspense fallback={<VaultSkeleton />}>
          <VaultHub />
        </Suspense>
      </VaultShell>
    </Suspense>
  );
}
