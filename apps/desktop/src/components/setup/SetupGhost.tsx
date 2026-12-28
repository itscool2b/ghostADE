import { usePrefersReducedMotion } from "@ghost/ui";
import {
  type FlightPose,
  type GhostFlier,
  type GhostHandle,
  type GhostMood,
  ghostFlier,
  perchIn,
} from "@ghost/ui/graphite";
import {
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { leaveGhost } from "../../lib/tour/handover";
import { DrawnGhost } from "../DrawnGhost";
import { homePose } from "../tour/sight";

/**
 * What the ghost is doing: `waiting` for the profile to say whether this is the first launch,
 * `drawing` itself in the middle of the window, or `there`, on the page's perch.
 */
export type GhostStage = "waiting" | "drawing" | "there";

export interface SetupGhostHandle {
  /** Setup is closing: the ghost stays in the window where it stands, for whoever comes on next. */
  leave(): void;
}

/** The furthest the way to the heading and the way to the picture bow. */
const BOW = 110;
/** How long after it pops out of the air it has come round and is set down, in ms (ghostLife.ts). */
const SET_DOWN = 850;

const perchOf = (layer: HTMLElement): FlightPose | null => {
  const node = layer.querySelector<HTMLElement>("[data-perch]");
  return node && node.offsetWidth > 0 ? perchIn(layer, node) : null;
};

/** The middle of what the window shows, a little larger than its place in the greeting. */
const middleOf = (layer: HTMLElement): FlightPose => ({
  x: layer.clientWidth / 2,
  y: layer.scrollTop + layer.clientHeight * 0.47,
  size: Math.max(84, Math.min(120, layer.clientWidth * 0.1, layer.clientHeight * 0.15)),
});

/**
 * What the ghost flies in: setup's scroller, whose child it is, so it moves along with the page. Asked
 * of its own box, because a parent's ref is still empty while its children are being put in place.
 */
const roomOf = (body: HTMLElement | null) => body?.parentElement ?? null;

/**
 * Setup's one ghost. On the first launch it draws itself in the middle of the window and flies to its
 * place in the heading; from there it goes to the middle of the picture, and it leaves the page from
 * wherever it stands. A page only keeps an empty perch for it (`data-perch`), so it is never drawn
 * twice and never blinks out between two pages. A later launch has it pop out of the air on its perch.
 *
 * Nothing waits for it: every page works from its first frame.
 */
export function SetupGhost({
  stage,
  perch,
  hurried,
  mood = "idle",
  ghost,
  onDrawn,
  onThere,
  ref,
}: {
  readonly stage: GhostStage;
  /** Which perch the page has; a new one is flown to. */
  readonly perch: string;
  /** The opening was skipped: it is at its place at once. */
  readonly hurried: boolean;
  readonly mood?: GhostMood;
  readonly ghost: RefObject<GhostHandle | null>;
  readonly onDrawn: () => void;
  /** It is at its first place: flown there, or popped out of the air and set down. */
  readonly onThere: () => void;
  readonly ref?: Ref<SetupGhostHandle>;
}) {
  const body = useRef<HTMLDivElement>(null);
  const flier = useRef<GhostFlier | null>(null);
  const stoodAt = useRef<string | null>(null);
  const drew = useRef(false);
  const reduced = usePrefersReducedMotion();
  // Out of sight until it is drawing, or until it pops out of the air.
  const [shown, setShown] = useState(false);
  const visible = shown || stage === "drawing" || (stage === "there" && (reduced || drew.current));

  useLayoutEffect(() => {
    const room = roomOf(body.current);
    if (!room || !body.current) return;
    flier.current ??= ghostFlier(
      body.current,
      () => ghost.current,
      () => room.clientWidth,
    );
    const it = flier.current;
    if (stage === "waiting") return;
    if (stage === "drawing") {
      drew.current = true;
      it.stand(middleOf(room));
      return;
    }
    const place = () => perchOf(room) ?? it.now;
    const from = stoodAt.current;
    stoodAt.current = perch;
    if (from === perch) return;
    if (reduced || (from === null && (hurried || !drew.current))) {
      it.stand(place());
      if (reduced || drew.current) onThere();
      return;
    }
    void it.fly(place, { bow: BOW }).then((there) => {
      if (there) onThere();
    });
  }, [stage, perch, hurried, reduced, ghost, onThere]);

  // A window that changes size, or a page that does, takes its perch along.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Another perch is another page to watch.
  useEffect(() => {
    const room = roomOf(body.current);
    if (!room || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const it = flier.current;
      if (!it || it.flying || stage === "waiting") return;
      const place = stage === "drawing" ? middleOf(room) : perchOf(room);
      if (place) it.stand(place);
    });
    observer.observe(room);
    for (const node of room.querySelectorAll(".setup-column, .setup-content"))
      observer.observe(node);
    return () => observer.disconnect();
  }, [stage, perch]);

  // Not drawn, it is conjured. Two frames in, it knows that it is on the screen.
  useEffect(() => {
    if (stage !== "there" || shown) return;
    if (reduced || drew.current) {
      setShown(true);
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void ghost.current?.vanish(true);
        setShown(true);
        void ghost.current?.appear();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [stage, shown, reduced, ghost]);
  useEffect(() => {
    if (!shown || drew.current) return;
    const timer = setTimeout(onThere, reduced ? 0 : SET_DOWN);
    return () => clearTimeout(timer);
  }, [shown, reduced, onThere]);

  useImperativeHandle(ref, () => ({
    leave: () => {
      const room = roomOf(body.current);
      const it = flier.current;
      if (!body.current || !room || !it || stoodAt.current === null) return;
      const box = room.getBoundingClientRect();
      const { x, y, size } = it.now;
      leaveGhost(
        { x: box.left - room.scrollLeft + x, y: box.top - room.scrollTop + y, size },
        { body: body.current, home: homePose },
      );
    },
  }));

  return (
    <div
      ref={body}
      className="setup-ghost"
      data-testid="setup-ghost"
      data-away={visible ? undefined : ""}
      aria-hidden="true"
    >
      <DrawnGhost ghost={ghost} drawn={stage !== "drawing"} mood={mood} onDrawn={onDrawn} />
    </div>
  );
}
