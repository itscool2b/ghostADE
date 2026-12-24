import type { CSSProperties } from "react";
import pictures from "../product-images.json";

export type PictureName = keyof typeof pictures;

/** A picture of the app, from the capture script (scripts/product-images.mjs), its room kept. */
export function Shot({
  name,
  alt,
  className = "",
}: {
  name: PictureName;
  alt: string;
  className?: string;
}) {
  const { width, height } = pictures[name];
  return (
    <figure
      className={`shot ${className}`.trim()}
      style={{ "--shot-ratio": width / height } as CSSProperties}
    >
      <img
        src={`/product/${name}.webp`}
        width={width}
        height={height}
        alt={alt}
        loading="lazy"
        decoding="async"
      />
    </figure>
  );
}
