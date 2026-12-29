import { useRef } from "react";
import { useScrollEntrance } from "../motion";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Phone } from "./Phone";
import { AnswerScreen, AssistantScreen, PairScreen } from "./PhoneScreens";

const CHAPTERS: readonly Chapter[] = [
  {
    name: "answer",
    title: "Answer a request",
    text: "Claude Code wants to run the shortcut tests. Try allowing or rejecting the request on the phone.",
    scene: <AnswerScreen />,
  },
  {
    name: "pair",
    id: "pairing",
    title: "Pair your phone",
    text: "Scan the code or open the link in a browser. It works once and expires in ten minutes.",
    scene: <PairScreen />,
  },
  {
    name: "assistant",
    title: "Send a task",
    text: "Connect Grok Bot, Muse, Hermes or OpenClaw to send work to Ghost and get the results back.",
    scene: <AssistantScreen />,
  },
];

/** The handset rises into place, then holds still for input. */
function Handset() {
  const phone = useRef<HTMLDivElement>(null);
  useScrollEntrance(phone);
  return (
    <div ref={phone} className="away-phone">
      <Phone>
        <ChapterScenes />
      </Phone>
    </div>
  );
}

export function RemoteStory() {
  return (
    <Chapters id="remote" chapters={CHAPTERS} className="away">
      <div className="away-in wrap">
        <div className="away-head">
          <h2 className="title" id="remote-title">
            Take your agents with you.
          </h2>
          <p>
            Your agents keep working on your computer. Follow along on your iPhone or in a browser.
          </p>
        </div>
        <Handset />
        <div className="away-controls">
          <ChapterList />
          <p className="away-line">
            Remote access requires a free Ghost account in the app. Your computer connects out to
            the relay. Sessions are encrypted end to end.
          </p>
        </div>
      </div>
    </Chapters>
  );
}
