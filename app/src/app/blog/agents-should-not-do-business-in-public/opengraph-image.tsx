import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("agents-should-not-do-business-in-public");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("agents-should-not-do-business-in-public");
}
