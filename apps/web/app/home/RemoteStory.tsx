import { useMemo, useRef, useState } from "react";
import { type Chapter, ChapterList, ChapterScenes, Chapters } from "./Chapters";
import { Phone } from "./Phone";
import { AroundPhone, PhoneGhost, type PhoneGhostHandle } from "./PhoneGhost";
import { AnswerScreen, AssistantScreen, PairScreen } from "./PhoneScreens";

const CHAPTERS: readonly Chapter[] = [
  {
    name: "answer",
    title: "Answer a request",
    text: "Your iPhone tells you when a chat needs you. Allow it once, and the work goes on.",
    scene: <AnswerScreen />,
  },
  {
    name: "pair",
    id: "pairing",
    title: "Pair your phone with a code",
    text: "Scan the code or open the link in a browser. It works once, for ten minutes.",
    scene: <PairScreen />,
  },
  {
    name: "assistant",
    title: "Link an assistant",
    text: "Grok Bot, Muse, Hermes and OpenClaw can send tasks to Ghost and receive the results.",
    scene: <AssistantScreen />,
  },
];

/**
 * Away from the computer: a whole phone on a field of the strong blue. Its glass is the stage of
 * every chapter (PhoneScreens.tsx), the ghost looks over its upper edge, and behind it stand a few
 * flat shapes, the round of the ghost's head, the slant of its eyes and the drips of its hem, which
 * move to another arrangement with every chapter.
 */
export function RemoteStory() {
  const ghost = useRef<PhoneGhostHandle>(null);
  const [corner, setCorner] = useState<HTMLElement | null>(null);
  const around = useMemo(() => ({ ghost, corner }), [corner]);
  return (
    <AroundPhone value={around}>
      <Chapters id="remote" chapters={CHAPTERS} className="away">
        <div className="away-shapes" aria-hidden="true">
          <i data-shape="head" />
          <i data-shape="hem" />
          <i data-shape="hem" />
          <i data-shape="hem" />
          <i data-shape="dot" />
          <i data-shape="eye" />
          <i data-shape="eye" />
        </div>
        <div className="wrap away-in">
          <div className="away-head" data-reveal="rise">
            <h2 className="title" id="remote-title">
              Review the work from anywhere.
            </h2>
            <p className="lead">
              Answer a request on your phone while your agents keep working on your computer. Use
              Ghost for iPhone or a browser. Remote access needs a free Ghost account, made in the
              app.
            </p>
            <p className="away-line">
              The connection is outbound: Ghost connects to the relay, and your phone session stays
              encrypted end to end.
            </p>
          </div>
          <div className="away-phone" data-reveal="rise">
            <PhoneGhost ref={ghost} />
            <Phone>
              <ChapterScenes />
            </Phone>
            <div className="away-corner" ref={setCorner} />
          </div>
          <ChapterList className="away-list" />
        </div>
      </Chapters>
    </AroundPhone>
  );
}
