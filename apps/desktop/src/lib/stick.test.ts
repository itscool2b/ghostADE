import { beforeEach, describe, expect, it } from "vitest";
import {
  edgeKey,
  isScrollKey,
  isScrollUpKey,
  isScrollUpWheel,
  keyScrollsLog,
  type LogView,
  pressTakesOver,
  REPIN_DISTANCE,
  type Scroller,
  StickToBottom,
  stepKey,
  UNANNOUNCED_SCROLL,
} from "./stick";

/** A scroll container: the browser clamps `scrollTop` to what the content allows. */
class FakeScroller implements Scroller {
  #top = 0;
  readonly #height: number;
  contentHeight: number;
  /** By how much the browser's rounded heights say more than the view can scroll. */
  rounded = 0;
  /** Not laid out: a browser then says 0 to everything, and puts it back where it stood after. */
  hidden = false;

  constructor(contentHeight: number, clientHeight = 400) {
    this.contentHeight = contentHeight;
    this.#height = clientHeight;
  }

  get clientHeight(): number {
    return this.hidden ? 0 : this.#height;
  }

  get scrollHeight(): number {
    return this.hidden ? 0 : Math.max(this.contentHeight, this.#height);
  }

  get scrollTop(): number {
    return this.hidden ? 0 : this.#top;
  }

  set scrollTop(value: number) {
    if (this.hidden) return;
    this.#top = Math.min(Math.max(0, value), this.scrollHeight - this.rounded - this.clientHeight);
  }

  /** How far the view is from the bottom. */
  get distance(): number {
    return this.scrollHeight - this.#top - this.clientHeight;
  }

  /** Content shrank: like a browser's layout, clamps the position to what is left. */
  shrinkTo(contentHeight: number): void {
    this.contentHeight = contentHeight;
    this.scrollTop = this.#top;
  }
}

/** A streamed frame: the content grows and React's layout effect follows. */
function commit(scroller: FakeScroller, stick: StickToBottom, growth = 20): void {
  scroller.contentHeight += growth;
  stick.follow();
}

describe("StickToBottom", () => {
  let scroller: FakeScroller;
  let stick: StickToBottom;

  /** The log goes behind Settings and comes back; the agent writes on meanwhile. */
  const visitSettings = () => {
    scroller.hidden = true;
    stick.onScroll();
    stick.follow();
    commit(scroller, stick, 300);
    stick.acknowledgeAdjustment();
    scroller.hidden = false;
    stick.follow();
  };

  beforeEach(() => {
    scroller = new FakeScroller(2_000);
    stick = new StickToBottom(scroller);
    stick.follow();
  });

  it("follows growing content while pinned", () => {
    for (let frame = 0; frame < 30; frame += 1) commit(scroller, stick);
    expect(stick.pinned).toBe(true);
    expect(scroller.distance).toBe(0);
  });

  it("keeps its pin through virtual layout corrections, but never restores a released pin", () => {
    scroller.scrollTop -= 300;
    stick.acknowledgeAdjustment();
    commit(scroller, stick);
    expect(stick.pinned).toBe(true);
    expect(scroller.distance).toBe(0);
    stick.release();
    scroller.scrollTop -= 300;
    stick.acknowledgeAdjustment();
    const reading = scroller.scrollTop;
    commit(scroller, stick);
    expect(stick.pinned).toBe(false);
    expect(scroller.scrollTop).toBe(reading);
  });

  it("is held at its end after a visit to Settings, with what was written meanwhile", () => {
    visitSettings();
    expect(stick.pinned).toBe(true);
    expect(scroller.distance).toBe(0);
  });

  it("leaves a reader where they were while Settings was open", () => {
    stick.release();
    scroller.scrollTop -= 700;
    stick.onScroll();
    const reading = scroller.scrollTop;
    visitSettings();
    expect(stick.pinned).toBe(false);
    expect(scroller.scrollTop).toBe(reading);
  });

  it("keeps small upward wheel steps between 60 Hz commits (Chromium's event order)", () => {
    // Forty 8 px trackpad steps, each one under the old 32 px "still at the bottom" threshold.
    const start = scroller.scrollTop;
    for (let step = 0; step < 40; step += 1) {
      stick.release(); // the wheel event
      scroller.scrollTop -= 8; // the scroll lands...
      stick.onScroll(); // ...and its event arrives before the next commit
      commit(scroller, stick);
    }
    expect(stick.pinned).toBe(false);
    expect(scroller.scrollTop).toBe(start - 320);
    expect(scroller.distance).toBe(320 + 40 * 20);
  });

  it("keeps a wheel step whose scroll event arrives after the next commit (WebKit's order)", () => {
    const start = scroller.scrollTop;
    stick.release(); // wheel dy=-120
    scroller.scrollTop -= 120;
    commit(scroller, stick); // the commit runs before the scroll event is dispatched
    stick.onScroll();
    commit(scroller, stick);
    expect(scroller.scrollTop).toBe(start - 120);
  });

  it("keeps a wheel step that WebKit applies only after the next commit", () => {
    // Asynchronous scrolling: the wheel event arrives, a commit runs, then the scroll lands.
    stick.release();
    commit(scroller, stick);
    const beforeScroll = scroller.scrollTop;
    scroller.scrollTop -= 120;
    stick.onScroll();
    commit(scroller, stick);
    expect(stick.pinned).toBe(false);
    expect(scroller.scrollTop).toBe(beforeScroll - 120);
  });

  it("notices a large upward scroll with no intent event at the next commit", () => {
    // A screen reader or a focus scrolling into view: only the position says it, and WebKit has
    // not dispatched the scroll event yet.
    scroller.scrollTop -= 120;
    const reader = scroller.scrollTop;
    commit(scroller, stick);
    expect(stick.pinned).toBe(false);
    expect(scroller.scrollTop).toBe(reader);
  });

  it("notices a large upward scroll from its scroll event alone", () => {
    scroller.scrollTop -= UNANNOUNCED_SCROLL + 1;
    stick.onScroll();
    expect(stick.pinned).toBe(false);
  });

  it("keeps following through the browser's own small adjustments", () => {
    // Traced in WebKit: the last block's entrance transform settles (the scrollable overflow
    // shrinks a few pixels, so the browser clamps scrollTop down), and in the same frame the
    // stream adds a line. Without an intent event, that is not the reader.
    for (let frame = 0; frame < 30; frame += 1) {
      scroller.shrinkTo(scroller.contentHeight - 3);
      if (frame % 2 === 0) stick.onScroll(); // sometimes its scroll event arrives first
      commit(scroller, stick, 22);
      stick.onScroll();
    }
    expect(stick.pinned).toBe(true);
    expect(scroller.distance).toBe(0);
  });

  it("ignores the scroll event that echoes its own write", () => {
    commit(scroller, stick); // writes scrollTop; its scroll event is still queued
    stick.release(); // the reader's wheel arrives first...
    stick.onScroll(); // ...then the echo, at exactly the written position
    expect(stick.pinned).toBe(false);
    const reader = scroller.scrollTop;
    commit(scroller, stick);
    expect(scroller.scrollTop).toBe(reader);
  });

  it("re-pins when the reader scrolls back down to the bottom", () => {
    stick.release();
    scroller.scrollTop -= 600;
    stick.onScroll();
    for (let frame = 0; frame < 10; frame += 1) commit(scroller, stick);
    // Back down to within reach of the bottom, while the stream keeps growing it.
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - (REPIN_DISTANCE - 10);
    stick.onScroll();
    expect(stick.pinned).toBe(true);
    commit(scroller, stick);
    expect(scroller.distance).toBe(0);
  });

  it("stays put when the reader scrolls down but stops short of the bottom", () => {
    stick.release();
    scroller.scrollTop -= 600;
    stick.onScroll();
    scroller.scrollTop += 300;
    stick.onScroll();
    expect(stick.pinned).toBe(false);
    const reader = scroller.scrollTop;
    commit(scroller, stick);
    expect(scroller.scrollTop).toBe(reader);
  });

  it("is not fooled by the browser clamping the view after content shrank", () => {
    scroller.shrinkTo(scroller.contentHeight - 150); // a block collapsed
    stick.onScroll();
    expect(stick.pinned).toBe(true);
    commit(scroller, stick);
    expect(scroller.distance).toBe(0);
  });

  it("pins again once the content no longer overflows (a fresh turn)", () => {
    stick.release();
    scroller.scrollTop -= 600;
    stick.onScroll();
    scroller.shrinkTo(100); // the next turn starts empty
    stick.follow();
    expect(stick.pinned).toBe(true);
    for (let frame = 0; frame < 40; frame += 1) commit(scroller, stick);
    expect(scroller.distance).toBe(0);
  });

  describe("while its reader opens something in it", () => {
    let start: number;

    /** What was pressed opens by `growth`, or closes by as much, and comes to rest. */
    const opens = (growth: number) => {
      stick.hold();
      for (let frame = 0; frame < 10; frame += 1) {
        scroller.shrinkTo(scroller.contentHeight + growth / 10);
        stick.follow();
      }
      stick.rest();
    };

    beforeEach(() => {
      start = scroller.scrollTop;
    });

    it("leaves the line they pressed where it is, and takes its end up once it is there again", () => {
      opens(300);
      expect(scroller.scrollTop).toBe(start);
      expect(stick.pinned).toBe(false);
      opens(-300);
      expect(scroller.scrollTop).toBe(start);
      expect(stick.pinned).toBe(true);
      commit(scroller, stick);
      expect(scroller.distance).toBe(0);
    });

    it("is not taken along by the agent while that is open", () => {
      opens(300);
      for (let frame = 0; frame < 10; frame += 1) commit(scroller, stick);
      expect(scroller.scrollTop).toBe(start);
      expect(stick.pinned).toBe(false);
    });

    it("does not take the end up before what closes has come to rest", () => {
      opens(300);
      stick.hold();
      scroller.shrinkTo(scroller.contentHeight - 300); // it closes...
      stick.follow();
      expect(stick.pinned).toBe(false);
      commit(scroller, stick, 8); // ...while the row under it still settles
      expect(scroller.scrollTop).toBe(start);
      scroller.shrinkTo(scroller.contentHeight - 8);
      stick.rest();
      expect(stick.pinned).toBe(true);
    });

    it("nor a pixel before it is there, which would show as a dip", () => {
      opens(300);
      scroller.shrinkTo(scroller.contentHeight - 298);
      stick.follow();
      expect(scroller.distance).toBe(2);
      expect(stick.pinned).toBe(false);
      scroller.shrinkTo(scroller.contentHeight - 2);
      stick.follow();
      expect(stick.pinned).toBe(true);
    });

    it("and knows its end where the browser's heights are rounded past it", () => {
      scroller.rounded = 1.4; // Windows at 150 %
      stick.pin();
      opens(300);
      expect(stick.pinned).toBe(false);
      opens(-300);
      expect(scroller.distance).toBeCloseTo(1.4);
      expect(stick.pinned).toBe(true);
    });

    it("stays where it is in a log that was all in view, while it opens", () => {
      scroller.shrinkTo(300);
      stick.follow();
      stick.hold();
      commit(scroller, stick, 40); // still all in view: the end is not taken up yet
      commit(scroller, stick, 300);
      expect(scroller.scrollTop).toBe(0);
      expect(stick.pinned).toBe(false);
      stick.rest();
      expect(scroller.scrollTop).toBe(0);
    });

    it("leaves the end to whoever scrolled away themselves", () => {
      stick.release();
      opens(300);
      opens(-300);
      expect(scroller.distance).toBe(0);
      expect(stick.pinned).toBe(false);
      // And one who scrolls while it opens has gone away as well.
      stick.pin();
      stick.hold();
      stick.release();
      expect(stick.held).toBe(false);
      stick.rest();
      commit(scroller, stick);
      expect(stick.pinned).toBe(false);
    });

    it("goes to the end for whoever asks for it", () => {
      expect(stick.held).toBe(false);
      opens(300);
      expect(stick.held).toBe(true);
      stick.pin();
      expect(stick.held).toBe(false);
      expect(scroller.distance).toBe(0);
      commit(scroller, stick);
      expect(scroller.distance).toBe(0);
    });

    it("follows again once they scroll down to the end of it", () => {
      opens(300);
      scroller.scrollTop += 290;
      stick.onScroll();
      expect(stick.pinned).toBe(true);
    });

    it("remembers it through a visit to Settings", () => {
      opens(300);
      scroller.hidden = true;
      stick.onScroll();
      stick.rest();
      stick.follow();
      scroller.hidden = false;
      stick.follow();
      expect(stick.pinned).toBe(false);
      expect(scroller.scrollTop).toBe(start);
      opens(-300);
      expect(stick.pinned).toBe(true);
    });
  });

  describe("tells what it shows", () => {
    let views: LogView[];

    beforeEach(() => {
      views = [];
      stick = new StickToBottom(scroller, (view) => views.push(view));
    });

    it("once its reader lets go, comes back, or is at its end again", () => {
      stick.follow();
      stick.release();
      stick.release();
      commit(scroller, stick);
      expect(views).toEqual(["away"]);
      stick.pin();
      expect(views).toEqual(["away", "end"]);
    });

    it("with no way back to offer while all of it is in view", () => {
      scroller.shrinkTo(300);
      stick.follow();
      stick.release(); // a key, the wheel, a press beside the words
      expect(views).toEqual(["all"]);
      commit(scroller, stick); // and it follows again, as nobody has gone anywhere
      expect(views).toEqual(["all", "end"]);
      for (let frame = 0; frame < 40; frame += 1) commit(scroller, stick);
      expect(views).toEqual(["all", "end"]);
      expect(scroller.distance).toBe(0);
    });

    it("and that there is more, once a part that is opened reaches past the pane", () => {
      scroller.shrinkTo(300);
      stick.follow();
      stick.release(); // Home, just as the part begins to open
      commit(scroller, stick, 300);
      expect(views).toEqual(["all", "away"]);
      expect(scroller.scrollTop).toBe(0);
    });

    it("with no way back to offer for the step down something opened has made", () => {
      stick.follow();
      stick.hold();
      commit(scroller, stick, 200); // the list goes along with it, and is not there yet
      expect(views).toEqual(["all"]);
      scroller.scrollTop += 200 - REPIN_DISTANCE;
      stick.acknowledgeAdjustment();
      stick.rest();
      expect(views).toEqual(["all"]);
      commit(scroller, stick, 1); // and there is one from there on
      expect(views).toEqual(["all", "away"]);
      scroller.shrinkTo(scroller.contentHeight - REPIN_DISTANCE - 1);
      stick.follow();
      expect(views).toEqual(["all", "away", "end"]);
    });

    it("and there is one once something long has come to rest", () => {
      stick.follow();
      stick.hold();
      commit(scroller, stick, 200);
      stick.rest();
      expect(views).toEqual(["all", "away"]);
    });

    it("behind Settings as well, where nothing says how much there is to see", () => {
      scroller.hidden = true;
      stick.release();
      expect(views).toEqual(["away"]);
    });
  });

  it("tells of each step to the end that moved the view, and of no other", () => {
    let steps = 0;
    stick = new StickToBottom(scroller, undefined, () => {
      steps += 1;
    });
    stick.follow();
    expect(steps).toBe(0); // it stood there
    commit(scroller, stick);
    expect(steps).toBe(1);
    stick.follow();
    expect(steps).toBe(1);
    scroller.scrollTop -= 10; // the browser, settling
    stick.follow();
    expect(steps).toBe(2);
    scroller.shrinkTo(1_900); // and holding the view to what is left
    stick.follow();
    expect(steps).toBe(3);
    stick.release();
    commit(scroller, stick);
    expect(steps).toBe(3);
  });

  it("does not re-pin a released view on a commit that finds it unmoved", () => {
    stick.release();
    for (let frame = 0; frame < 5; frame += 1) commit(scroller, stick);
    expect(stick.pinned).toBe(false);
    expect(scroller.distance).toBe(100);
  });
});

describe("scroll intent", () => {
  it("treats only upward, unmodified wheel turns as scrolling up", () => {
    expect(isScrollUpWheel({ deltaY: -8, ctrlKey: false })).toBe(true);
    expect(isScrollUpWheel({ deltaY: 8, ctrlKey: false })).toBe(false);
    expect(isScrollUpWheel({ deltaY: 0, ctrlKey: false })).toBe(false);
    // macOS reports a trackpad pinch as a ctrl-wheel.
    expect(isScrollUpWheel({ deltaY: -8, ctrlKey: true })).toBe(false);
  });

  it("knows the keys that scroll up", () => {
    for (const key of ["PageUp", "ArrowUp", "Home"]) {
      expect(isScrollUpKey({ key, shiftKey: false })).toBe(true);
    }
    expect(isScrollUpKey({ key: " ", shiftKey: true })).toBe(true);
    for (const key of [" ", "PageDown", "ArrowDown", "End", "a"]) {
      expect(isScrollUpKey({ key, shiftKey: false })).toBe(false);
    }
  });

  it("knows the keys that move a log at all, whatever is held with them", () => {
    for (const key of ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]) {
      expect(isScrollKey({ key })).toBe(true);
    }
    for (const key of ["ArrowLeft", "Enter", "Tab", "a", "Shift"]) {
      expect(isScrollKey({ key })).toBe(false);
    }
  });

  it("knows the keys that go to an end of the log", () => {
    const plain = { shiftKey: false, altKey: false, metaKey: false };
    expect(edgeKey({ ...plain, key: "Home" })).toBe("start");
    expect(edgeKey({ ...plain, key: "End" })).toBe("end");
    expect(edgeKey({ ...plain, key: "ArrowUp", metaKey: true })).toBe("start");
    expect(edgeKey({ ...plain, key: "ArrowDown", metaKey: true })).toBe("end");
    for (const key of ["ArrowUp", "ArrowDown", "PageUp", "PageDown", " ", "a"]) {
      expect(edgeKey({ ...plain, key })).toBeNull();
    }
    // Those choose words, or belong to the window.
    expect(edgeKey({ ...plain, key: "Home", shiftKey: true })).toBeNull();
    expect(edgeKey({ ...plain, key: "ArrowUp", altKey: true })).toBeNull();
  });

  it("knows the keys that go a line or a page, and which way", () => {
    const plain = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
    for (const key of ["PageUp", "ArrowUp"]) expect(stepKey({ ...plain, key })).toBe(-1);
    for (const key of ["PageDown", "ArrowDown", " "]) expect(stepKey({ ...plain, key })).toBe(1);
    expect(stepKey({ ...plain, key: " ", shiftKey: true })).toBe(-1);
    for (const key of ["a", "Enter", "Tab"]) expect(stepKey({ ...plain, key })).toBeNull();
    for (const held of ["altKey", "ctrlKey", "metaKey"]) {
      expect(stepKey({ ...plain, key: "PageUp", [held]: true })).toBeNull();
    }
  });

  it("knows when a key scrolls this log", () => {
    // Focus inside the log (a link, a tool row).
    expect(keyScrollsLog({ inLog: true, onPage: false, lastPressInLog: false })).toBe(true);
    // Nothing focused: the browser scrolls what was last clicked.
    expect(keyScrollsLog({ inLog: false, onPage: true, lastPressInLog: true })).toBe(true);
    expect(keyScrollsLog({ inLog: false, onPage: true, lastPressInLog: false })).toBe(false);
    // Typing in a field elsewhere scrolls nothing here, wherever the last click was.
    expect(keyScrollsLog({ inLog: false, onPage: false, lastPressInLog: true })).toBe(false);
  });

  it("knows when a press takes over the scrolling", () => {
    expect(pressTakesOver({ onContainer: true, button: 0 })).toBe(true); // the scrollbar
    expect(pressTakesOver({ onContainer: false, button: 1 })).toBe(true); // autoscroll
    expect(pressTakesOver({ onContainer: false, button: 0 })).toBe(false); // clicking content
  });
});
