import type { Metadata } from "next";
import { NotFoundBody } from "@/components/NotFoundBody";
import { RECOVER_SCRIPT } from "@/lib/mangledLink";

// Its own tab title, and noindex alone (the root layout's index, follow would sit next to it).
export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return (
    <div className="relative flex min-h-screen flex-col bg-panel text-foreground">
      {/* a short link whose "#" became "%23" lands here: put it back as /c#<body> first (lib/mangledLink) */}
      <script dangerouslySetInnerHTML={{ __html: RECOVER_SCRIPT }} />
      <NotFoundBody />
    </div>
  );
}
