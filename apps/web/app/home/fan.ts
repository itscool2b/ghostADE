import { type RefObject, useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

/** Deal the stack from the center. Use the actual CSS end positions at each breakpoint.
 * A second entrance gathers the spread first, then releases it again. */
function deal(fan: HTMLElement, again: boolean) {
  const cards = Array.from(fan.querySelectorAll<HTMLElement>(".pass-slot"));
  const poses = cards.map((el) => getComputedStyle(el).transform);
  return cards.map((card, i) => {
    const slot = Number(card.dataset.slot);
    const depth = Math.abs(slot);
    const end = poses[i] ?? "none";
    const stack = `translateY(${depth * 1.3}%) rotate(${slot * 2}deg) scale(.82)`;
    const move: Keyframe[] = [
      {
        transform: again ? end : `translateY(26%) rotate(${-9 + slot * 2}deg) scale(.68)`,
        opacity: again ? 1 : 0,
        easing: "cubic-bezier(.22,.72,.16,1)",
      },
      { transform: stack, opacity: 1, offset: 0.24, easing: "cubic-bezier(.7,0,.35,1)" },
      {
        transform: `translateY(-5%) rotate(${slot * 3}deg) scale(.95)`,
        offset: 0.38 - depth * 0.024,
        easing: "cubic-bezier(.18,.76,.18,1)",
      },
      {
        transform: `translateY(-2.5%) ${end}`,
        offset: 0.76 + depth * 0.023,
        easing: "cubic-bezier(.16,1,.5,1)",
      },
      { transform: end },
    ];
    return card.animate(move, { duration: 1480, fill: "both" });
  });
}

export function useFan(track: RefObject<HTMLElement | null>) {
  const reduced = useReducedMotion();
  const show = useRef<() => void>(() => {});
  const stop = useRef<() => void>(() => {});
  useEffect(() => {
    const fan = track.current;
    if (!fan || reduced || !Element.prototype.animate || !("IntersectionObserver" in window))
      return;
    let active: Animation[] = [];
    let fresh = true;
    const settle = () => {
      for (const animation of active) animation.cancel();
      active = [];
      delete fan.dataset.dealing;
    };
    const start = (again: boolean) => {
      settle();
      fresh = false;
      fan.dataset.dealing = "";
      active = deal(fan, again);
      const first = active[0];
      if (first)
        first.onfinish = () => {
          if (active[0] === first) settle();
        };
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (!entry.isIntersecting) {
          settle();
          if (entry.boundingClientRect.top > 0) fresh = true;
        } else if (
          entry.intersectionRatio >= 0.2 &&
          !document.hidden &&
          fresh &&
          !fan.matches(":focus-within")
        ) {
          start(false);
        }
      },
      { threshold: [0, 0.2] },
    );
    observer.observe(fan);
    show.current = () => start(true);
    stop.current = settle;
    window.addEventListener("resize", settle);
    document.addEventListener("visibilitychange", settle);
    fan.addEventListener("focusin", settle);
    return () => {
      observer.disconnect();
      settle();
      show.current = stop.current = () => {};
      window.removeEventListener("resize", settle);
      document.removeEventListener("visibilitychange", settle);
      fan.removeEventListener("focusin", settle);
    };
  }, [track, reduced]);
  return { replay: () => show.current(), settle: () => stop.current() };
}
