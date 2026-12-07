import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("private-after-quantum");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("private-after-quantum");
}
