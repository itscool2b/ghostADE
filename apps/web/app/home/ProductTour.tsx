import { Film } from "./Film";
import { Thread } from "./Thread";

/** The longer, optional walkthrough belongs with the full feature list. */
export function ProductTour() {
  return (
    <section className="product-tour" id="tour" aria-labelledby="tour-title">
      <h2 id="tour-title" className="title">
        Take a tour of Ghost.
      </h2>
      <Film />
      <Thread />
    </section>
  );
}
