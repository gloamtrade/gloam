import { docsCard } from "@/lib/docsCard";
import { KeyArt } from "@/lib/docsCardArt";

const title = "Private after quantum computers";
const subtitle = "Gloam's move to post-quantum encryption for every private payment.";

export const alt = `Gloam: ${title}. ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <KeyArt />, section: "Announcement" });
}
