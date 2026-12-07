import { postCard, postCardAlt } from "@/lib/postCard";

export const alt = postCardAlt("build-with-gloam-at-the-near-hackathon");
export { size, contentType } from "@/lib/docsCard";

export default function OpenGraphImage() {
  return postCard("build-with-gloam-at-the-near-hackathon");
}
