import type { ComposerTransport } from "../../lib/composer";
import { composerDraft } from "../../lib/composerDraft";
import { composing } from "../../lib/composing";
import { askingAgain, giveTyping, pasteAhead } from "../../lib/typing";

/**
 * Where the keyboard waits between two message boxes (lib/typing.ts): a field nobody sees, so that
 * what is written for a chat on its way is written as anywhere else. Keys read one by one would lose
 * an accent, an input method's word and a paste. What it holds goes into the draft of the chat it
 * was written for as the keyboard leaves it.
 *
 * Where no message box could come, the button that asks for it again does not take the keyboard: the
 * first space of a sentence would press it. It wears the ring (chat.css), and Enter presses it from
 * here, or a space before the first word.
 */
export function TypingAhead({ api }: { readonly api: ComposerTransport | undefined }) {
  const draft = (field: HTMLTextAreaElement) => composerDraft(field.dataset.typingAhead, api);
  return (
    <textarea
      // Out of a screen reader's way, and of the Tab key's, while nothing waits in it.
      hidden
      className="sr-only chat-typing-ahead"
      data-testid="typing-ahead"
      data-typing-ahead=""
      aria-label="Message"
      tabIndex={-1}
      onCompositionStart={(event) => {
        event.currentTarget.dataset.composing = "";
      }}
      onCompositionEnd={(event) => {
        delete event.currentTarget.dataset.composing;
        giveTyping();
      }}
      onPaste={(event) => {
        const { dataset, readOnly } = event.currentTarget;
        const { files } = event.clipboardData;
        if (readOnly || dataset.typingAhead === undefined) return;
        // As in a message box, where files go beside the words.
        if (files.length > 0) event.preventDefault();
        pasteAhead(dataset.typingAhead, {
          text: event.clipboardData.getData("text/plain"),
          files: Array.from(files),
        });
      }}
      onKeyDown={(event) => {
        if (composing(event.nativeEvent)) return;
        const field = event.currentTarget;
        const again = askingAgain(field.dataset.typingAhead);
        const first = field.value === "";
        const alone = !(event.ctrlKey || event.metaKey || event.altKey);
        if ((event.key === "Enter" && !event.shiftKey) || (event.key === " " && first && again)) {
          event.preventDefault();
          again?.click();
        } else if (event.key === "Tab" && !event.shiftKey && again) {
          event.preventDefault();
          again.focus();
        } else if (event.key === "Backspace" && first && alone && !field.readOnly)
          draft(field).type((text) => [...text].slice(0, -1).join(""));
      }}
      // A dialog that closed has given the keyboard back, and the message box may be there by now.
      onFocus={giveTyping}
      onBlur={(event) => {
        const field = event.currentTarget;
        const words = field.value;
        field.value = "";
        delete field.dataset.composing;
        if (words) draft(field).type((text) => text + words);
        // A dialog gives the keyboard back to where it was, and so does a window that comes back.
        const back = document.activeElement === field || event.relatedTarget?.closest("dialog");
        if (!back) field.hidden = true;
      }}
    />
  );
}
