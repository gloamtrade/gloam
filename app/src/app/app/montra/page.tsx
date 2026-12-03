import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app/AppShell";
import { ClientOnly } from "@/components/app/ClientOnly";
import { MontraView } from "@/components/app/MontraView";
import { ELYSIUM } from "@/lib/elysium";
import { MONTRA_LAUNCHER_ADDRESS } from "@/lib/montra";

export const metadata: Metadata = {
  title: "Launch on Montra privately",
  description: "Launch a token on Montra, or buy one, from your private balance on Elysium.",
  robots: { index: false, follow: false },
};

export default function MontraPage() {
  // Dark until Gloam's launcher is deployed and set in lib/montra, and while Elysium is off.
  if (!MONTRA_LAUNCHER_ADDRESS || !ELYSIUM) notFound();
  return (
    <AppShell title="Montra" subtitle="Launch or buy on Montra from your private balance on Elysium.">
      {/* The balance and the network live in this browser. */}
      <ClientOnly>
        <MontraView />
      </ClientOnly>
    </AppShell>
  );
}
