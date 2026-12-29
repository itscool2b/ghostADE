import { useMemo, useRef } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Phone } from "./Phone";
import { AroundPhone, PhoneGhost, type PhoneGhostHandle } from "./PhoneGhost";
import { AnswerScreen, AssistantScreen, PairScreen } from "./PhoneScreens";

const CHAPTERS: readonly Chapter[] = [
  {
    name: "answer",
    title: "Try an approval",
    text: "Claude Code wants to run a test. Allow it once or reject the request on the phone.",
    scene: <AnswerScreen />,
  },
  {
    name: "pair",
    id: "pairing",
    title: "Pair your device",
    text: "Scan the code or open the link in a browser. It works once and expires in ten minutes.",
    scene: <PairScreen />,
  },
  {
    name: "assistant",
    title: "Link an assistant",
    text: "Grok Bot, Muse, Hermes and OpenClaw can send tasks to Ghost and receive the results.",
    scene: <AssistantScreen />,
  },
];

/** A whole phone beside the three things a paired device can do. */
export function RemoteStory() {
  const ghost = useRef<PhoneGhostHandle>(null);
  const around = useMemo(() => ({ ghost }), []);
  return (
    <AroundPhone value={around}>
      <Chapters id="remote" chapters={CHAPTERS} className="away wrap">
        <div className="away-in">
          <div className="away-head" data-reveal="rise">
            <h2 className="title" id="remote-title">
              Step away from your desk.
            </h2>
            <p className="lead">
              Your agents keep working on your computer. Follow along in Ghost for iPhone or a
              browser.
            </p>
          </div>
          <div className="away-phone" data-reveal="rise">
            <PhoneGhost ref={ghost} />
            <Phone>
              <ChapterScenes />
            </Phone>
          </div>
          <ChapterList className="away-list" />
          <p className="away-line">
            Remote access needs a free Ghost account, made in the app. Your computer connects out to
            the relay. The session stays encrypted end to end.
          </p>
        </div>
      </Chapters>
    </AroundPhone>
  );
}
