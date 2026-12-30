/**
 * Puts words on the clipboard, also ones still on their way: an address the relay is being asked
 * for, or a command whose link is made with the press. WebKit lets a page write only inside the
 * press itself, so there they are promised at once and follow when they are known.
 */
export async function copyText(text: string | Promise<string>): Promise<void> {
  if (typeof text === "string") return navigator.clipboard.writeText(text);
  const promised = text.then((words) => new Blob([words], { type: "text/plain" }));
  // Where they never come, that is what is said below, and not that the clipboard refused.
  promised.catch(() => {});
  if (typeof ClipboardItem === "function" && typeof navigator.clipboard.write === "function") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": promised })]);
      return;
    } catch {
      // An engine that takes no promise takes the words themselves, once they are here.
    }
  }
  await navigator.clipboard.writeText(await text);
}
