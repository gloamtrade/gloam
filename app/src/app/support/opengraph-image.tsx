import { docsCard } from "@/lib/docsCard";
import { ChatArt } from "@/lib/docsCardArt";

const title = "Support";
const subtitle = "How to reach the Gloam team, where to check if a network is down, and short answers.";

export const alt = `Gloam support: ${subtitle}`;
export { size, contentType } from "@/lib/docsCard";

/** The page sets its own openGraph, which drops the site's card: this puts one back. */
export default function OpenGraphImage() {
  return docsCard({ title, subtitle, art: <ChatArt />, section: "Support" });
}
