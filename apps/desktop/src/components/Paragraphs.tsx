/**
 * What Rust says in several facts, a paragraph each: it puts a blank line between them. They stay
 * the same paragraphs when their words change, so nothing is drawn anew under a reader.
 */
export function Paragraphs({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  return text
    .split(/\n\s*\n/)
    .filter((part) => part.trim() !== "")
    .map((part, place) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: a paragraph is its place.
      <p key={place} className={className}>
        {part}
      </p>
    ));
}
