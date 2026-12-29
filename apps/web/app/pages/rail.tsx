import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { Roost } from "../home/Roost";
import { Perch } from "../home/Thread";
import { Disclosure, SectionLink } from "../ui";

export interface Stop {
  readonly id: string;
  readonly label: string;
}

/** The same anchors in a sticky index for wide screens and a native fold on small ones. */
export function Index({
  id,
  label,
  summary,
  stops,
  children,
}: {
  id: string;
  label: string;
  summary: string;
  stops: readonly Stop[];
  children: ReactNode;
}) {
  return (
    <div className="index-layout" id={id}>
      <Rail label={label} stops={stops} />
      <Disclosure className="index-menu" summary={summary}>
        <nav aria-label={label}>
          {stops.map(({ id: target, label: name }) => (
            <SectionLink key={target} href={`#${target}`}>
              {name}
            </SectionLink>
          ))}
        </nav>
      </Disclosure>
      <div className="index-content">{children}</div>
    </div>
  );
}

/** How far down the window a part has to come to be the one that is read. */
const READING = 0.3;

/** Which of the stops is being read, by where the page is. */
function useReading(stops: readonly Stop[], rail: RefObject<HTMLElement | null>): number {
  const [reading, setReading] = useState(0);
  useEffect(() => {
    if (!stops.length) return;
    let tops: number[] = [];
    let frame = 0;
    const read = () => {
      frame = 0;
      // Beside the text only: a narrow window has no rail, and nothing to keep up.
      if (!rail.current?.offsetWidth) return;
      const line = window.scrollY + window.innerHeight * READING;
      const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      let at = 0;
      for (const [index, top] of tops.entries()) if (top <= line) at = index;
      setReading(end ? tops.length - 1 : at);
    };
    const measure = () => {
      tops = stops.map(({ id }) => {
        const node = document.getElementById(id);
        return node ? node.getBoundingClientRect().top + window.scrollY : Number.POSITIVE_INFINITY;
      });
      read();
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(read);
    };
    const resized = new ResizeObserver(measure);
    resized.observe(document.body);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, [stops, rail]);
  return reading;
}

/**
 * What a long page is made of, beside it: a link to each part, and the ghost at the one that is
 * being read. It goes over to the next as the reader does. The list follows it when it is longer
 * than the window.
 */
export function Rail({ label, stops }: { label: string; stops: readonly Stop[] }) {
  const rail = useRef<HTMLDivElement>(null);
  const reading = useReading(stops, rail);
  useEffect(() => {
    const box = rail.current;
    const link = box?.querySelectorAll<HTMLElement>("a")[reading];
    if (!box || !link || box.scrollHeight <= box.clientHeight) return;
    box.scrollTo({ top: link.offsetTop - (box.clientHeight - link.offsetHeight) / 2 });
  }, [reading]);
  return (
    <div className="rail" ref={rail}>
      <nav aria-label={label}>
        {stops.map(({ id, label: name }, index) => (
          <SectionLink
            key={id}
            href={`#${id}`}
            aria-current={index === reading ? "location" : undefined}
          >
            <Perch className="rail-ghost" empty={index !== reading} />
            {name}
          </SectionLink>
        ))}
        <Roost on={reading} />
      </nav>
    </div>
  );
}
