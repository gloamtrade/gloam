/**
 * Whether payroll asks a second person to approve a run before it pays
 * (lib/payrollApproval). Off unless NEXT_PUBLIC_PAYROLL_APPROVALS is "1",
 * "true", "on" or "yes" (any case). Off, payroll runs exactly as before: no
 * approvers card, no check before a payment, and /app/payroll/approve is a 404.
 *
 * No imports, so a page can read it without pulling in the payroll engine.
 */
export function payrollApprovalsFrom(raw: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

export const PAYROLL_APPROVALS: boolean = payrollApprovalsFrom(process.env.NEXT_PUBLIC_PAYROLL_APPROVALS);
