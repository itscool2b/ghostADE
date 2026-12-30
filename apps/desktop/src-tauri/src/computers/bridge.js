// What Ghost puts in another computer's page, before the page's own scripts: the one object the page
// and this window speak through, and nothing else of Ghost's. It is there only in the remote page
// itself, never in a frame and never at another address, and it can do three things: say how this
// window looks, take what the page says about itself, and hand the page what Ghost tells it. What
// the page says is checked where it arrives (bridge.rs), whoever called `say`.
(() => {
  // Written in here as the page opens (bridge.rs): its address, this window's look, and the keys.
  const ghost = GIVEN;
  if (window.top !== window.self || location.origin !== ghost.origin) return;
  if (!/^\/remote\/?$/.test(location.pathname)) return;
  const say = (message) => {
    try {
      window.ipc.postMessage(JSON.stringify({ ...message, ghost: 1 }));
    } catch {
      // The window is closing.
    }
  };
  const listeners = new Set();
  Object.defineProperty(window, "ghostWindow", {
    value: Object.freeze({
      look: ghost.look,
      say,
      listen: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      hear: (message) => {
        for (const listener of [...listeners]) listener(message);
      },
    }),
  });
  // While the page has the keyboard this window gets no key, so the few that are Ghost's own
  // everywhere (Settings > Keyboard) go back to it.
  window.addEventListener(
    "keydown",
    (event) => {
      const held = ghost.command
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
      if (!event.isTrusted || !held || event.altKey || event.shiftKey || event.repeat) return;
      if (event.isComposing || !ghost.keys.includes(event.key.toLowerCase())) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      say({ type: "key", key: event.key.toLowerCase() });
    },
    true,
  );
})();
