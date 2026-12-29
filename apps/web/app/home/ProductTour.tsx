import { Film } from "./Film";
import { Thread } from "./Thread";

/** The same tour plays inline and at its original address. */
export function ProductTour({ wrap = false }: { wrap?: boolean }) {
  return (
    <section
      className={wrap ? "product-tour wrap" : "product-tour"}
      id="tour"
      aria-labelledby="tour-title"
    >
      <h2 id="tour-title" className="title">
        Inside the workspace
      </h2>
      <Film />
      <Thread />
    </section>
  );
}
