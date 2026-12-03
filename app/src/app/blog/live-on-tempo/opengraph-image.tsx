import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("live-on-tempo");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("live-on-tempo");
}
