import { type RefObject, useEffect, useRef } from "react";
import { useReducedMotion } from "../motion";

const TAU = 2 * Math.PI;
const clamp = (t: number) => Math.min(1, Math.max(0, t));
const ease = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t));

/** Bring the actual nine marks together, then land each in its own link. The orbit is
 * projected once per entrance. The browser interpolates transforms between those points. */
function assemble(map: HTMLElement, canvas: HTMLElement) {
  const center = canvas.getBoundingClientRect();
  const marks = Array.from(map.querySelectorAll<SVGElement>(".network-agent > svg"));
  const targets = marks.map((mark) => mark.getBoundingClientRect());
  const mobile = matchMedia("(max-width: 839px)").matches;
  const rx = Math.min(center.width * (mobile ? 0.38 : 0.52), center.height * 0.94);
  const ry = Math.min(center.height * (mobile ? 0.46 : 0.36), rx);
  const radius = Math.min(rx, ry);
  const zoom = Math.min(mobile ? 1.45 : 2.45, radius / 44 + 0.65);
  const cx = center.left + center.width / 2;
  const cy = center.top + center.height / 2;
  const animations: Animation[] = [];
  const animate = (el: Element, frames: Keyframe[], duration: number, delay = 0) => {
    animations.push(el.animate(frames, { duration, delay, fill: "both" }));
  };
  const show = (el: Element, delay: number, x: number) =>
    animate(
      el,
      [
        { opacity: 0, transform: `translateX(${x}px)`, easing: "cubic-bezier(.16,1,.3,1)" },
        { opacity: 1, transform: "translateX(0)" },
      ],
      280,
      delay,
    );

  for (const [i, mark] of marks.entries()) {
    const rect = targets[i];
    if (!rect) continue;
    // Fan out from a tight stack. Marks at the front travel faster and are larger.
    const shift = i / (marks.length - 1);
    const frames: Keyframe[] = [];
    const x0 = cx - rect.left - rect.width / 2;
    const y0 = cy - rect.top - rect.height / 2;
    for (let f = 0; f <= 72; f++) {
      const t = f / 72;
      const spread = 1 - (1 - clamp((t - shift * 0.09) / 0.31)) ** 3;
      // Open the circle into a half arc in reading order before the marks depart.
      const land = ease((t - 0.57 - shift * 0.085) / 0.3);
      const fan = ease((t - 0.4) / 0.3);
      const arc = TAU * ((i / marks.length) * (1 - fan) + shift * 0.5 * fan);
      const theta = (mobile ? Math.PI : -Math.PI / 2) - arc + 2.6 * (1 - ease(t / 0.57));
      const depth = Math.sin(theta);
      const perspective = 1 / (1 - depth * 0.14);
      const x = rx * Math.cos(theta) * spread * perspective;
      const y = ry * depth * spread * perspective;
      const tilt = (mobile ? 0.055 : 0.2) * Math.cos(t * 4.6) * (1 - fan);
      const dx = (x0 + x * Math.cos(tilt) - y * Math.sin(tilt)) * (1 - land);
      const dy =
        (y0 + y * Math.cos(tilt) + x * Math.sin(tilt) - heightLift(land, radius)) * (1 - land);
      const scale = land + (1 - land) * zoom * perspective * (0.35 + 0.65 * spread);
      const rotate = (1 - land) * ((1 - spread) * (-70 + shift * 120) + 7 * Math.cos(theta));
      frames.push({
        transform: `translate3d(${dx}px,${dy}px,0) rotate(${rotate}deg) scale(${scale})`,
        opacity: String(ease((spread - 0.1) / 0.55) * (0.79 + 0.21 * perspective)),
      });
    }
    animate(mark, frames, 2340);
    for (const label of mark.parentElement?.querySelectorAll("span") ?? [])
      show(label, 1920 + shift * 235, -12);
  }
  const ghost = canvas.querySelector(".network-core .g-ghost");
  if (ghost)
    animate(
      ghost,
      [
        {
          transform: "rotate(-60deg) scale(.48)",
          opacity: 0,
          easing: "cubic-bezier(.2,.82,.22,1.16)",
        },
        { transform: "rotate(6deg) scale(1.26)", opacity: 1, offset: 0.36, easing: "ease-in-out" },
        { transform: "rotate(0deg) scale(1)", opacity: 1 },
      ],
      1660,
    );
  const lines = canvas.querySelectorAll(".network-lines");
  lines.forEach((line, i) => {
    animate(
      line,
      [
        {
          clipPath: i ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)",
          opacity: 0,
          easing: "cubic-bezier(.2,.78,.3,1)",
        },
        { clipPath: "inset(0 0 0 0)", opacity: 1 },
      ],
      760,
      1320 + i * 190,
    );
  });
  map.querySelectorAll(".network-way").forEach((item, i) => {
    show(item, 1600 + i * 55, 22);
  });
  for (const el of map.querySelectorAll(".network-all,.network-selection"))
    show(el, mobile ? 2020 : 1770, 0);
  return animations;
}

const heightLift = (land: number, radius: number) => Math.sin(land * Math.PI) * radius * 0.48;

/** Never hold up navigation. Focus, touch, a fast scroll or a resize can settle the map
 * immediately. Re-entering from the top replays it. Links remain native throughout. */
export function useNetworkMotion(stage: RefObject<HTMLElement | null>) {
  const reduced = useReducedMotion();
  const replay = useRef<() => void>(() => {});
  useEffect(() => {
    const root = stage.current;
    const canvas = root?.querySelector<HTMLElement>(".network-canvas");
    const map = root?.querySelector<HTMLElement>(".network-map");
    if (
      !root ||
      !canvas ||
      !map ||
      reduced ||
      !Element.prototype.animate ||
      !("IntersectionObserver" in window)
    )
      return;
    let playing: Animation[] = [];
    let armed = true;
    let origin = 0;
    let frame = 0;
    // If the reader scrolls quickly through the entrance, let the map arrive with them.
    const advance = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const distance = clamp(
          (scrollY - origin) / Math.max(canvas.clientHeight, innerHeight * 0.55),
        );
        for (const animation of playing) animation.updatePlaybackRate(1 + distance * 1.6);
      });
    };
    const settle = () => {
      window.removeEventListener("scroll", advance);
      cancelAnimationFrame(frame);
      frame = 0;
      for (const animation of playing) animation.cancel();
      playing = [];
      delete map.dataset.assembling;
    };
    const start = () => {
      settle();
      armed = false;
      map.dataset.assembling = "";
      playing = assemble(map, canvas);
      origin = scrollY;
      window.addEventListener("scroll", advance, { passive: true });
      const first = playing[0];
      if (first)
        first.onfinish = () => {
          if (playing[0] === first) settle();
        };
    };
    replay.current = start;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (!entry.isIntersecting) {
          if (entry.boundingClientRect.top > 0) armed = true;
          settle();
          delete map.dataset.live;
        } else if (entry.intersectionRatio >= 0.12) {
          map.dataset.live = "";
          if (armed && !document.hidden && !map.matches(":focus-within")) start();
        }
      },
      { threshold: [0, 0.12] },
    );
    observer.observe(canvas);
    const pause = () => {
      if (document.hidden) {
        settle();
        delete map.dataset.live;
      } else {
        observer.unobserve(canvas);
        observer.observe(canvas);
      }
    };
    const interact = () => {
      if (playing.length) settle();
    };
    window.addEventListener("resize", interact);
    map.addEventListener("focusin", interact);
    map.addEventListener("pointerdown", interact);
    document.addEventListener("visibilitychange", pause);
    return () => {
      observer.disconnect();
      settle();
      delete map.dataset.live;
      window.removeEventListener("resize", interact);
      map.removeEventListener("focusin", interact);
      map.removeEventListener("pointerdown", interact);
      document.removeEventListener("visibilitychange", pause);
      replay.current = () => {};
    };
  }, [reduced, stage]);
  return replay;
}
