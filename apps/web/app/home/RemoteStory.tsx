import { useEffect, useRef, useState } from "react";
import { useInView, useReducedMotion } from "../motion";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Phone } from "./Phone";
import { AnswerScreen, AssistantScreen, PairScreen } from "./PhoneScreens";
import { Playback } from "./Playback";

const CHAPTERS: readonly Chapter[] = [
  {
    name: "answer",
    title: "Approval",
    text: "When Claude Code asks to run a test, you can approve or reject it from your phone.",
    scene: <AnswerScreen />,
  },
  {
    name: "pair",
    id: "pairing",
    title: "Pairing",
    text: "Scan the code or open the link once within ten minutes to pair your phone.",
    scene: <PairScreen />,
  },
  {
    name: "assistant",
    title: "Assistant",
    text: "Send tasks to Ghost from Grok Bot, Muse, Instinct, Hermes or OpenClaw and get the results back.",
    scene: <AssistantScreen />,
  },
];

function smooth(value: number) {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
}

/** Follow ordinary scroll in both directions. The field measures the approach and the sticky
 * frame measures the release. Neither is transformed, so a resize or a jump is just another frame. */
function usePhoneScroll() {
  const stage = useRef<HTMLDivElement>(null);
  const nearby = useInView(stage, { rootMargin: "25% 0px" });
  const reduced = useReducedMotion();
  useEffect(() => {
    const frame = stage.current;
    const field = frame?.closest("section");
    if (!frame || !field || reduced || !nearby) return;
    let pending = 0;
    const paint = () => {
      pending = 0;
      const { top, height } = frame.getBoundingClientRect();
      const inset = Number.parseFloat(getComputedStyle(frame).top) || 0;
      const distance = (field.getBoundingClientRect().top - inset) / height;
      const released = (inset - top) / height;
      // Settle near the start of the pin. A jump to the middle must leave the controls
      // stationary even on the first frame, before an observer has measured the stage.
      const rise = smooth((distance + 0.08) / 0.52);
      const exit = smooth(released / 0.86);
      // Narrow the stage only after both columns have passed the header.
      const withdraw = smooth((released - 0.66) / 0.34);
      frame.style.setProperty("--rise", rise.toFixed(4));
      frame.style.setProperty("--exit", exit.toFixed(4));
      frame.style.setProperty("--withdraw", withdraw.toFixed(4));
    };
    const move = () => {
      if (!pending) pending = requestAnimationFrame(paint);
    };
    paint();
    window.addEventListener("scroll", move, { passive: true });
    window.addEventListener("resize", move);
    return () => {
      window.removeEventListener("scroll", move);
      window.removeEventListener("resize", move);
      cancelAnimationFrame(pending);
      for (const key of ["--rise", "--exit", "--withdraw"]) frame.style.removeProperty(key);
    };
  }, [nearby, reduced]);
  return stage;
}

export function RemoteStory() {
  const stage = usePhoneScroll();
  const [held, setHeld] = useState(false);
  return (
    <Chapters id="remote" chapters={CHAPTERS} className="away" loop paused={held}>
      <div className="away-stage" ref={stage}>
        <div className="away-in wrap">
          <div className="away-intro">
            <h2 className="title" id="remote-title">
              Take your agents <span className="title-line">with you.</span>
            </h2>
            <p className="lead">
              Your agents keep working on your computer. Follow along on your iPhone or in a
              browser.
            </p>
          </div>
          <div className="away-controls">
            <ChapterList />
            <Playback subject="phone demo" held={held} onChange={setHeld} />
            <p className="away-line">
              Remote access requires a free Ghost account in the app. Your computer connects out to
              the relay. Sessions are encrypted end to end.
            </p>
          </div>
          <div className="away-phone">
            <Phone>
              <ChapterScenes />
            </Phone>
          </div>
        </div>
      </div>
    </Chapters>
  );
}
