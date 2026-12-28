/**
 * A field of one line holds a name, a path, an address or what is looked for, so the system leaves
 * it as it was typed. A Mac laid its correction over Search and would have put it in with the next
 * space, and WebView2 underlined names in red. A box of several lines is prose: there the person's
 * own settings hold, unless the box says otherwise itself (a list of files, a program's arguments).
 */

/** What is typed into, as far as this needs it: an `<input>`. */
interface Field {
  readonly tagName: string;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
}

/** Only as the field takes the keyboard, so nothing has to say it, a new field least of all. */
export function leaveAsTyped(field: Field): void {
  if (field.tagName !== "INPUT" || field.hasAttribute("spellcheck")) return;
  field.setAttribute("spellcheck", "false");
  if (!field.hasAttribute("autocorrect")) field.setAttribute("autocorrect", "off");
  if (!field.hasAttribute("autocapitalize")) field.setAttribute("autocapitalize", "off");
}

export function leaveLinesAsTyped(): void {
  document.addEventListener("focusin", (event) => {
    if (event.target instanceof Element) leaveAsTyped(event.target);
  });
}
