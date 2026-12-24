import { useEffect, useRef, useState } from "react";
import { SectionLink } from "../ui";
import { FactoryStory } from "./FactoryStory";
import { HandoffStory } from "./HandoffStory";
import { RemoteStory } from "./RemoteStory";

/**
 * The three stories, at the computer and away from it. A small switch stays under the bar while
 * they go by: it says which of the two the reader is in, and goes to the other.
 */
export function Stories() {
  const all = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const remote = all.current?.querySelector("#remote");
    if (!remote || typeof IntersectionObserver === "undefined") return;
    // It meets the part of the page above the middle of the window: its top has gone past it.
    const observer = new IntersectionObserver(
      (entries) => setAway(entries[entries.length - 1]?.isIntersecting ?? false),
      { rootMargin: "100000px 0px -50% 0px" },
    );
    observer.observe(remote);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="stories" ref={all} data-away={away ? "" : undefined}>
      <nav className="switch" aria-label="Stories">
        <span className="switch-capsule" aria-hidden="true" />
        <SectionLink href="#handoff" aria-current={away ? undefined : "true"}>
          On your computer
        </SectionLink>
        <SectionLink href="#remote" aria-current={away ? "true" : undefined}>
          From anywhere
        </SectionLink>
      </nav>
      <HandoffStory />
      <FactoryStory />
      <RemoteStory />
    </div>
  );
}
