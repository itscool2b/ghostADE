import { FactoryStory } from "./FactoryStory";
import { HandoffStory } from "./HandoffStory";
import { RemoteStory } from "./RemoteStory";

/** The three stories, a window each: from one agent to the next, all of them together, and away. */
export function Stories() {
  return (
    <>
      <HandoffStory />
      <FactoryStory />
      <RemoteStory />
    </>
  );
}
