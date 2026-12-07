import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("private-agent-payments");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("private-agent-payments");
}
