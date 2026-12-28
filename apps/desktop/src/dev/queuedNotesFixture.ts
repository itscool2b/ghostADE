/** Messages sent from Annotate while the agent works, as Rust keeps them. No page, no agent. */
import type { ChatImageContext } from "../bindings";
import type { ChatImagesApi } from "../lib/chatImages";

const NOTES = [
  { typed: "", label: "Start free · Button", note: "Make this button bolder" },
  { typed: "On the pricing page", label: "Simple pricing · Heading", note: "One size smaller" },
];

/** Their previews in the queue: the typed words, then each note as its own paragraph. */
export const QUEUED_NOTES = NOTES.map(({ typed, note }) => `${typed}\n\n${note}`);

/** The marked part of the page, as Annotate cuts it out. */
function picture(): string {
  const canvas = document.createElement("canvas");
  canvas.width = 560;
  canvas.height = 360;
  const page = canvas.getContext("2d");
  if (!page) throw new Error("Canvas unavailable");
  page.fillStyle = "#ffffff";
  page.fillRect(0, 0, 560, 360);
  page.fillStyle = "#17181a";
  page.fillRect(48, 64, 300, 36);
  page.fillRect(48, 220, 148, 52);
  page.fillStyle = "#c9ccd1";
  page.fillRect(48, 128, 420, 14);
  page.fillRect(48, 156, 340, 14);
  page.strokeStyle = "#8cc3ff";
  page.lineWidth = 8;
  page.strokeRect(32, 204, 180, 84);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}

export function queuedNotesImages(): ChatImagesApi {
  const noted = (context: ChatImageContext) =>
    context.type === "queued" ? NOTES[Number(context.prompt_id.split("-")[1]) - 1] : undefined;
  return {
    list: async (_chat, context) => {
      const sent = noted(context);
      if (!sent) return { images: [], annotations: [] };
      return {
        images: [{ name: "Image", source: { type: "message", context, index: 0 } }],
        annotations: [{ label: sent.label, note: sent.note, details: "<button>", image: 0 }],
        files: [],
        typed_units: sent.typed.length,
      };
    },
    preview: async () => ({ png_base64: picture(), width: 560, height: 360 }),
  };
}
