import { askedParts } from "../../lib/chat/asked";

/** What an agent asks: its first paragraph as a heading, and what follows it as text to read. */
export function AskedWords({ words }: { readonly words: string }) {
  const [head, rest] = askedParts(words);
  if (rest === null) return head;
  return (
    <>
      {head}
      <span className="chat-asked-rest">{rest}</span>
    </>
  );
}
