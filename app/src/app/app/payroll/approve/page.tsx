import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app/AppShell";
import { ClientOnly } from "@/components/app/ClientOnly";
import { ApproveRun } from "@/components/app/payroll/ApproveRun";
import { PAYROLL_APPROVALS } from "@/lib/payrollApprovalsFlag";

export const metadata: Metadata = {
  title: "Approve a payroll run",
  // the run rides in the link's fragment: there is nothing here to index
  robots: { index: false, follow: false },
};

export default function ApprovePayrollPage() {
  // Behind NEXT_PUBLIC_PAYROLL_APPROVALS (lib/payrollApprovalsFlag): off, this page does not exist.
  if (!PAYROLL_APPROVALS) notFound();
  return (
    <AppShell title="Approve a run" subtitle="Check the run, then approve or reject it with your wallet.">
      {/* The run is read from the link's fragment, which never leaves this browser. */}
      <ClientOnly>
        <ApproveRun />
      </ClientOnly>
    </AppShell>
  );
}
