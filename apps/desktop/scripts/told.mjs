/**
 * What a page tells its window of the look it wears, in the order it says it: `window.told` holds
 * "look_coming dark aura" and "look_settled". A browser has no window that would hear it, so this goes
 * into the page before anything else, `page.addInitScript(told)`, and leans on nothing in this file.
 */
export function told() {
  window.told = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 0,
    unregisterCallback: () => {},
    invoke: async (command, look) => {
      if (!command.startsWith("look_")) throw { code: "internal", message: `No ${command} here.` };
      window.told.push([command, ...Object.values(look ?? {})].join(" "));
      return null;
    },
  };
}
