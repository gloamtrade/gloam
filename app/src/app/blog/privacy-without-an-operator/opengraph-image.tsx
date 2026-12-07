import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("privacy-without-an-operator");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("privacy-without-an-operator");
}
