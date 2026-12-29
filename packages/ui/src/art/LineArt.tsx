import type { ReactNode } from "react";

/**
 * A drawing by hand, in one clean line. Its lines draw themselves once as it is mounted, each path
 * in its turn (`--i` on a path or a group), and then it stands still (owner, 28 December 2026: until
 * then its line wobbled). Without scripts, or where motion is not welcome, it is there whole.
 * Decorative. The desktop's art.css styles it.
 */
export function LineArt({
  viewBox,
  className,
  children,
}: {
  viewBox: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      className={className ? `line-art ${className}` : "line-art"}
      viewBox={viewBox}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}
