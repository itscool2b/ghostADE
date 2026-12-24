import { Film } from "./Film";
import { Library } from "./Library";

/** One day in the window from beginning to end (Film.tsx), and all else that is in it (Library.tsx). */
export function Features() {
  return (
    <section className="features" id="features" aria-labelledby="features-title" data-zone="">
      <div className="wrap features-head">
        <h2 className="title" id="features-title" data-reveal="rise">
          <span className="title-line">From the first edit</span>{" "}
          <span className="title-line">to the final review.</span>
        </h2>
      </div>
      <Film />
      <Library />
    </section>
  );
}
