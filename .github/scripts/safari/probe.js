// The first line every page runs: it keeps what goes wrong, and fetches what the walk asks of the page.
(() => {
  const told = [];
  const pointer = [];
  const tell = (kind, text) => {
    if (told.length < 120) told.push(`${Math.round(performance.now())} ms ${kind}: ${String(text).slice(0, 500)}`);
  };
  addEventListener(
    "error",
    (event) =>
      tell(
        "error",
        event.target && event.target !== window && event.target.tagName
          ? `${event.target.tagName} ${event.target.currentSrc || event.target.src || event.target.href}`
          : `${event.message} ${event.filename}:${event.lineno}:${event.colno} ${event.error?.stack ?? ""}`,
      ),
    true,
  );
  addEventListener("unhandledrejection", (event) => tell("rejection", event.reason?.stack ?? event.reason));
  addEventListener("securitypolicyviolation", (event) => tell("refused", `${event.violatedDirective} ${event.blockedURI} ${event.sample}`));
  for (const level of ["error", "warn"]) {
    const was = console[level];
    console[level] = (...words) => {
      tell(level, words.map((word) => word?.stack ?? word).join(" "));
      was.apply(console, words);
    };
  }
  for (const kind of ["pointerdown", "pointerup", "click", "wheel"])
    addEventListener(kind, (event) => pointer.length < 400 && pointer.push([kind, event.clientX, event.clientY, event.pointerType ?? "", event.screenX, event.screenY]), true);
  window.__probe = { told, pointer };
  const me = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.__answer = (id, value) =>
    fetch(`/__answer/${id}`, { method: "POST", body: JSON.stringify(value) }).catch(() => {});
  const orders = async () => {
    await fetch(`/__hello?me=${me}&at=${encodeURIComponent(location.pathname + location.search)}`, { cache: "no-store" }).catch(() => {});
    for (;;) {
      try {
        const answer = await fetch(`/__next?me=${me}`, { cache: "no-store" });
        const id = (await answer.text()).trim();
        if (id === "bye") return;
        if (!id) continue;
        await new Promise((done) => {
          const order = document.createElement("script");
          order.src = `/__order/${id}.js`;
          order.onload = order.onerror = () => {
            order.remove();
            done();
          };
          (document.head ?? document.documentElement).append(order);
        });
      } catch {
        await new Promise((done) => setTimeout(done, 200));
      }
    }
  };
  addEventListener("pageshow", (event) => event.persisted && orders());
  orders();
  document.currentScript.remove();
})();
