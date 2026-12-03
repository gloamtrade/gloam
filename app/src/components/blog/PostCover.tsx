import { ART } from "@/lib/asciiCovers";
import type { PostCoverId } from "@/lib/posts";

/*
 * Post covers: the post's figure from lib/asciiCovers, drawn in a monospace
 * font on a plain surface. The type scales with the box (globals.css
 * .ascii-art), so the same markup is the full cover on a post and the
 * thumbnail in the lists.
 */

/**
 * size "figure": the full cover at the top of a post. "feature": the same in a
 * fixed shape, for the latest post on /research. "thumb": the same for the
 * rows. The figure is decoration: the post's title says what it is.
 */
export function PostCover({
  id,
  size = "figure",
  className = "",
}: {
  id: PostCoverId;
  size?: "figure" | "feature" | "thumb";
  className?: string;
}) {
  const box =
    size === "thumb" ? "post-thumb" : size === "feature" ? "post-feature" : "min-h-[340px] sm:min-h-[480px]";
  return (
    <div aria-hidden className={`ascii-cover gl-panel ${box} ${className}`}>
      <pre className="ascii-art">
        {ART[id].map((line, i) => (
          <span key={i} className="block">
            {line.map((seg, j) => (
              <span key={j} className={seg.s ? "text-sealed" : undefined}>
                {seg.t}
              </span>
            ))}
          </span>
        ))}
      </pre>
    </div>
  );
}
