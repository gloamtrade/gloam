import { StrictPolicyEntry } from "@/components/StrictPolicyEntry";

/** The partner portal: like /app, entered under its own enforced policy (StrictPolicyEntry). */
export default function PartnerDashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <StrictPolicyEntry />
      {children}
    </>
  );
}
