import { Fragment } from "react";

/**
 * Words of strangers beside each other. Each stands in a `<bdi>` of its own: one that is written
 * from right to left, or says it is, turns nothing around that stands beside it.
 */
export function Apart({
  words,
  by = " · ",
}: {
  readonly words: readonly string[];
  readonly by?: string;
}) {
  return words.map((word, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: two labels may be called the same.
    <Fragment key={at}>
      {at > 0 ? by : null}
      <bdi>{word}</bdi>
    </Fragment>
  ));
}
