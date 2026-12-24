import type { ChatImage, MessageMedia } from "../../bindings";
import { messageWithCards } from "../annotation";

export type MessageCard =
  | { readonly type: "image"; readonly image: ChatImage }
  | {
      readonly type: "file";
      readonly name: string;
      readonly bytes: number;
      readonly text?: string;
    };

/** The text without the notes from Annotate, which have their words on their selections' cards. */
function withoutNotes(text: string, { annotations, typed_units }: MessageMedia): string {
  return typed_units == null || typed_units < text.length
    ? messageWithCards(text, annotations)
    : text;
}

/** The actual attachment parts, in order. A literal marker in a person's words or in a file
 * remains untouched. File bodies come from the same visible text the chat already received. */
export function presentMessage(
  text: string,
  media?: MessageMedia | null,
  preview = false,
): { prose: string; cards: MessageCard[] } {
  if (!media) return { prose: text, cards: [] };
  const embedded = new Set(media.annotations.map((note) => note.image));
  const images = media.images.filter((_, index) => !embedded.has(index));
  const files = media.files ?? [];
  const cards: MessageCard[] = [];
  const boundary = media.typed_units;
  const visible = withoutNotes(text, media);
  let cursor = boundary ?? text.length;
  let photo = 0;
  let file = 0;
  while (cursor < visible.length) {
    const header = visible.slice(cursor, cursor + 300);
    const image = images[photo];
    if (image) {
      const label = /^\n\n\[Image(?:: ([^\r\n]+)| \d+)?\](?=\n|$)/.exec(header);
      if (label) {
        cards.push({ type: "image", image: { ...image, name: label[1] || image.name } });
        cursor += label[0].length;
        photo++;
        continue;
      }
    }
    const next = files[file];
    if (!next) break;
    const prefix = "\n\nAttached file: " + next.name + "\n";
    if (!header.startsWith(prefix)) break;
    const end = cursor + prefix.length + next.text_units;
    if (end > visible.length) break;
    const body = visible.slice(cursor + prefix.length, end);
    if (new TextEncoder().encode(body).byteLength !== next.bytes) break;
    cards.push({ type: "file", name: next.name, bytes: next.bytes, text: body });
    cursor = end;
    file++;
  }
  // A queue preview can end inside a header or file body. The full text belongs to the editor.
  if (preview) {
    for (const item of files.slice(file))
      cards.push({ type: "file", name: item.name, bytes: item.bytes });
  }
  for (const image of images.slice(photo)) cards.push({ type: "image", image });
  if (boundary == null || !cards.length) return { prose: visible, cards };
  const tail =
    preview && (photo < images.length || file < files.length) ? "" : visible.slice(cursor);
  return { prose: visible.slice(0, boundary) + tail, cards };
}

/** What a message says where there is no room for its cards: the typed words, then each note sent
 * from Annotate. A preview cut inside the notes still has them in its prose. */
export function messageWords(text: string, media?: MessageMedia | null, preview = false): string {
  const carded = media && withoutNotes(text, media) !== text;
  const notes = carded ? media.annotations.map(({ note }) => note ?? "") : [];
  return [presentMessage(text, media, preview).prose, ...notes]
    .map((words) => words.trim())
    .filter(Boolean)
    .join(" · ");
}

export function mayHaveAttachments(text: string) {
  return /\n\n(?:\[Image(?::| |\])|Attached file: )/.test(text);
}

export function messageSummary(text: string, media: MessageMedia | null, preview = false) {
  const { prose, cards } = presentMessage(text, media, preview);
  return (
    prose.trim() ||
    cards.map((card) => (card.type === "image" ? card.image.name : card.name)).join(", ") ||
    media?.annotations[0]?.label ||
    text
  );
}
