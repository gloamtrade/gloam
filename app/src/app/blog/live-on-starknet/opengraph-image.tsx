import { docsCard } from "@/lib/docsCard";
import { ShieldArt } from "@/lib/docsCardArt";

const title = "Gloam is live on Starknet";
const subtitle = "Private payments, payroll and claim links, built on STRK20.";

export const alt = `Gloam: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <ShieldArt />, section: "Announcement" });
}
