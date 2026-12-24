import { useEffect, useState } from "react";
import { Rail, type Stop } from "./rail";

/**
 * What a document is made of, under its title: its own headings, read from the page once it runs,
 * because the Worker may have put a newer text there than the site was built with. The text itself
 * is left as it is; its headings only get a place to link to.
 */
export function Contents() {
  const [stops, setStops] = useState<readonly Stop[]>([]);
  useEffect(() => {
    const headings = document.querySelectorAll<HTMLElement>(".legal-body h2");
    setStops(
      Array.from(headings, (heading, index) => {
        heading.id ||= `section-${index + 1}`;
        return { id: heading.id, label: heading.textContent ?? "" };
      }),
    );
    if (/^#section-\d+$/.test(location.hash))
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);
  return stops.length > 2 ? <Rail label="Contents" stops={stops} /> : null;
}
