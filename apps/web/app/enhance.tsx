import { useEffect } from "react";
import { useLocation } from "react-router";

import { useReducedMotion } from "./motion";
import { openDestination } from "./ui";

/** Links to parts the home page no longer has, as they stand in old posts, and where they go now. */
const MOVED = { "#shipped": "/changelog", "#themes": "/#colorways", "#rooftop": "/#games" };

/**
 * Inline boot script, the first thing in <head>. It sends an old link on before anything is drawn.
 * It writes the visitor's desktop system on the root, so what names it does so from the first frame
 * (platform.tsx); a phone or a tablet has none. It marks the page as scripted so a picture that
 * plays on arrival may wait for it, and removes the mark again if the app never hydrates, so nothing
 * stays hidden. The build hashes it into the static CSP (scripts/headers.mjs).
 */
export const BOOT_SCRIPT = `(function(){var d=document.documentElement,l=location,m=l.pathname==="/"&&${JSON.stringify(MOVED)}[l.hash];if(m)l.replace(m);var a=navigator.userAgent,s=/Android|iPhone|iPad|iPod/.test(a)?"":/Windows/.test(a)?"Windows":/Macintosh|Mac OS X/.test(a)?"macOS":/Linux|X11/.test(a)?"Linux":"";if(s)d.dataset.system=s;if(!("IntersectionObserver"in window))return;d.classList.add("js");setTimeout(function(){if(!d.hasAttribute("data-ready"))d.classList.remove("js")},4000)})();`;

const REDUCED = "(prefers-reduced-motion: reduce)";

/** As much of a page as Safari's floating bar can lie over on an iPhone, below the window's own height. */
const UNDER_BAR = 120;

/**
 * What every page does once its scripts have come:
 * - a link to a part that is folded opens it;
 * - arrivals (docs/design/visual-language.md, Motion): a block marked [data-reveal] is marked
 *   [data-revealed] once it enters, or at once under reduced motion. A block that takes focus
 *   arrives then too, wherever it is. Until the scripts come the page stands as it is printed,
 *   and what the reader has on screen by then, or above it, goes on standing: a reload in the
 *   middle of a page, a link to a part and a slow connection show nothing that has yet to arrive.
 *   What the reader has gone past has arrived as well, and stands there on the way back up;
 * - as a page's foot comes in, the ground behind the page takes the foot's colour (base.css), unless
 *   the window's scroll bar takes room of its own: its track shows that ground.
 */
export function Enhancements() {
  const reduced = useReducedMotion();
  const { hash } = useLocation();
  useEffect(() => {
    const target = document.getElementById(hash.slice(1));
    if (!target) return;
    const panel = target.closest<HTMLDetailsElement>("details.expand");
    if (panel && !panel.open) {
      openDestination(panel);
      target.scrollIntoView();
    }
  }, [hash]);
  useEffect(() => {
    const root = document.documentElement;
    // A scroll-driven animation would do it too, but in Chromium the page's words then lose the
    // screen's subpixels.
    const place = () =>
      root.toggleAttribute(
        "data-at-foot",
        window.innerWidth <= root.clientWidth &&
          // A page hardly higher than its window shows its foot from the start: at its top the ground is
          // the page's own all the same.
          window.scrollY * 2 > root.scrollHeight - window.innerHeight &&
          // The first of the two: under the home page the foot begins with the close.
          (document.querySelector(".close-field, .site-footer")?.getBoundingClientRect().top ??
            Number.POSITIVE_INFINITY) <
            window.innerHeight + UNDER_BAR,
      );
    place();
    window.addEventListener("scroll", place, { passive: true });
    return () => window.removeEventListener("scroll", place);
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    if (!root.hasAttribute("data-ready")) {
      for (const block of document.querySelectorAll("[data-reveal]"))
        if (block.getBoundingClientRect().top < window.innerHeight)
          block.removeAttribute("data-reveal");
      root.setAttribute("data-ready", "");
    }

    const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    let observer: IntersectionObserver | null = null;
    const arrive = (target: Element) => {
      target.setAttribute("data-revealed", "");
      observer?.unobserve(target);
    };
    if (typeof IntersectionObserver === "undefined" || reduced || matchMedia(REDUCED).matches) {
      for (const target of targets) arrive(target);
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) if (entry.isIntersecting) arrive(entry.target);
        },
        // As far up as any page goes: all that is above the window counts as seen.
        { threshold: 0.14, rootMargin: "99999px 0px -8% 0px" },
      );
      for (const target of targets) observer.observe(target);
    }

    // The page's last block can stay inside the strip the observer leaves at the foot of the
    // screen (the footer's name on a tall, narrow screen), so at the end of the page whatever is
    // on screen arrives as well.
    let frame = 0;
    const atEnd = () => {
      frame = 0;
      if (window.innerHeight + window.scrollY < root.scrollHeight - 2) return;
      for (const target of targets) {
        if (target.hasAttribute("data-revealed")) continue;
        const box = target.getBoundingClientRect();
        if (box.bottom <= 0 || box.top >= window.innerHeight) continue;
        arrive(target);
      }
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(atEnd);
    };
    // The keyboard reaches a control before the scroll has brought its block in: the browser
    // shows what takes focus only just inside the window, which can be that same strip at the
    // foot, and the reader would be on a control they cannot see. So a block that takes focus
    // arrives at once, with every block it stands in.
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      for (
        let block = event.target.closest<HTMLElement>("[data-reveal]");
        block;
        block = block.parentElement?.closest<HTMLElement>("[data-reveal]") ?? null
      ) {
        if (block.hasAttribute("data-revealed")) continue;
        arrive(block);
      }
    };
    if (observer) {
      window.addEventListener("scroll", onScroll, { passive: true });
      document.addEventListener("focusin", onFocus);
      onScroll();
    }

    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusin", onFocus);
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [reduced]);
  return null;
}
