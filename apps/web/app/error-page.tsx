import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { usePageVisible, useReducedMotion } from "./motion";

/** A page that is not there, in the tab and to search engines. */
export const MISSING_META = [
  { title: "Page not found · Ghost" },
  { name: "robots", content: "noindex" },
];

/** A page that failed in the browser. */
export const FAILED_META = [
  { title: "Something went wrong · Ghost" },
  { name: "robots", content: "noindex" },
];

/** Where it turns up when it is not the zero, one after another (pages.css says where each is). */
const OUT = ["first", "last", "beside"] as const;
/** How long it is the zero, how long it stays out, and how long it is nowhere, in ms. */
const HOME = 3200;
const AWAY = 2300;
const NOWHERE = 380;

/**
 * The zero of the big 404 is the ghost. It cannot keep to its place either: it twirls out of the
 * number, turns up on one of the fours or beside them, and pops back in. Pointed at, it is off at
 * once. In print, and where motion is not welcome, it stands there and the number is whole.
 */
function Zero() {
  const box = useRef<HTMLDivElement>(null);
  const ghost = useRef<GhostHandle>(null);
  /** Cuts short its stay where it is. */
  const caught = useRef<() => void>(undefined);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  useEffect(() => {
    const node = box.current;
    if (!node || reduced || !visible) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const stay = (ms: number, until?: boolean) =>
      new Promise<void>((next) => {
        timer = setTimeout(next, ms);
        if (until) caught.current = next;
      });
    const go = async (place: string) => {
      caught.current = undefined;
      await ghost.current?.vanish();
      if (over) return;
      await stay(NOWHERE);
      if (over) return;
      node.dataset.at = place;
      await ghost.current?.appear();
    };
    const haunt = async () => {
      for (let turn = 0; !over; turn += 1) {
        await stay(HOME, true);
        if (over) return;
        await go(OUT[turn % OUT.length] as string);
        if (over) return;
        await stay(AWAY, true);
        if (over) return;
        await go("zero");
      }
    };
    void haunt();
    return () => {
      over = true;
      clearTimeout(timer);
      caught.current = undefined;
      node.dataset.at = "zero";
      void ghost.current?.appear(true);
    };
  }, [reduced, visible]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: It only slips away from the hand; nothing depends on it.
    <div className="error-slot" ref={box} data-at="zero" onPointerEnter={() => caught.current?.()}>
      <div className="error-ghost">
        <Ghost ref={ghost} look />
      </div>
    </div>
  );
}

/**
 * What a page that is not there shows, and a page that failed: what happened, and the way on. The
 * Worker answers every page it does not have with the prerendered /404 (pages/not-found.tsx) and
 * status 404; the root's error boundary shows the same page, so the one served for /anything
 * hydrates as what the router finds there.
 */
export function ErrorPage({ missing }: { missing: boolean }) {
  return (
    <main id="main" className="page error-page" data-acts="">
      <div className="wrap center-head">
        <div className="error-code" aria-hidden="true">
          {missing ? <span>4</span> : null}
          {missing ? (
            <Zero />
          ) : (
            <div className="error-ghost">
              <Ghost look mood="wait" />
            </div>
          )}
          {missing ? <span>4</span> : null}
        </div>
        <h1 className="title">
          {missing ? "This page does not exist." : "This page could not load."}{" "}
          <span className="title-line">
            {missing ? "It may have moved." : "Your local workspace is unaffected."}
          </span>
        </h1>
        <div className="error-actions">
          <a className="btn btn-primary btn-lg" href="/">
            Go home
          </a>
          <a className="btn btn-quiet btn-lg" href="/download">
            Download Ghost
          </a>
        </div>
      </div>
    </main>
  );
}
