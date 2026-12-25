// Runs in the app's fixture page: a slow answer with a message queued behind it, as the scripted walk
// sends them, with every write of the transcript's position and what each frame's page says of it.
(() => {
  const plan = new URLSearchParams(location.hash.slice(1));
  const post = window.webkit?.messageHandlers?.log;
  const say = (line) => (post ? post.postMessage(line) : console.log(line));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const one = (id, at = document) => at.querySelector(`[data-testid="${id}"]`);
  const until = async (what, test, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) {
      const found = test();
      if (found) return found;
      if (Date.now() > end) throw new Error(`waited for ${what}`);
      await sleep(20);
    }
  };
  function tree(visit) {
    const root = [...document.querySelectorAll("*")].find((n) => Object.keys(n).some((k) => k.startsWith("__reactContainer$")));
    const key = Object.keys(root).find((k) => k.startsWith("__reactContainer$"));
    const stack = [root[key].stateNode?.current ?? root[key]];
    const seen = new Set();
    while (stack.length) {
      const fiber = stack.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      if (visit(fiber)) return;
      stack.push(fiber.sibling, fiber.child);
    }
  }
  function publisher() {
    let found = null;
    tree((fiber) => {
      for (let hook = fiber.memoizedState; hook && typeof hook === "object" && "memoizedState" in hook; hook = hook.next) {
        const value = hook.memoizedState;
        if (value && typeof value === "object" && typeof value.current === "function" && Object.keys(value).length === 1 && /updates/.test(String(value.current))) {
          found = value;
          return true;
        }
      }
      return false;
    });
    return found;
  }
  function transport() {
    let found = null;
    const seen = new Set();
    const look = (value, depth) => {
      if (found || !value || typeof value !== "object" || depth > 4 || seen.has(value)) return;
      seen.add(value);
      if (value instanceof Node || value === window) return;
      if (value.handlers && Array.isArray(value.attaches)) {
        found = value;
        return;
      }
      if (Array.isArray(value)) {
        for (const one of value.slice(0, 20)) look(one, depth + 1);
        return;
      }
      for (const name of Object.keys(value).slice(0, 60)) {
        if (/^(return|child|sibling|alternate|stateNode|_owner)$/.test(name)) continue;
        look(value[name], depth + 1);
      }
    };
    tree((fiber) => {
      look(fiber.memoizedProps, 0);
      for (let hook = fiber.memoizedState; !found && hook && typeof hook === "object" && "memoizedState" in hook; hook = hook.next) look(hook.memoizedState, 0);
      return found !== null;
    });
    return found;
  }
  const SLOW = "Here is the slow answer you asked for. It arrives a few words at a time, the way a model streams its text, so that the window has something to follow for almost five seconds. While it runs, a second prompt waits in the queue under the transcript, and the transcript keeps its last line in view the whole time. Nothing in it matters except that it grows by a line now and then, and that a reader who has not scrolled away sees each of them as it is written, to the very end.";

  async function run() {
    const { ev } = await import("/src/lib/chat/testing.ts");
    await until("the transcript", () => one("transcript"));
    await until("the publisher", () => publisher());
    await sleep(900);
    const send = (events) => publisher().current(events);
    const shell = await until("the transport", () => transport());
    const list = one("transcript");
    const writes = [];
    let on = false;
    const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    let reading = false;
    const scrollTo = Element.prototype.scrollTo;
    const where = () => (new Error().stack ?? "").split("\n").slice(2, 7).map((l) => l.replace(/https?:\/\/[^/]+\//, "").replace(/\?[^:]*/, "").trim()).join(" < ");
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get() { return top.get.call(this); },
      set(value) {
        const before = top.get.call(this);
        const way = reading ? "plain" : (plan.get("way") ?? "plain");
        const write = (to) => top.set.call(this, to);
        const again = (keepsAsking) => {
          // One asker for this scroller: the place last written, in the frames that follow.
          const end = top.get.call(this);
          if (end === before) return;
          window.askFor = { end, asks: 0, at: performance.now() };
          if (window.asking) return;
          window.asking = true;
          const turn = () => {
            const want = window.askFor;
            if (!want || top.get.call(this) !== want.end || !keepsAsking(want, () => { write(want.end > 0 ? want.end - 1 : 1); write(want.end); })) { window.asking = false; return; }
            want.asks += 1;
            requestAnimationFrame(turn);
          };
          requestAnimationFrame(turn);
        };
        if (way === "to") scrollTo.call(this, { top: value, behavior: "instant" });
        else if (way === "first") { scrollTo.call(this, { top: before, behavior: "instant" }); write(value); }
        else if (way === "twice") { write(value); const end = top.get.call(this); write(end - 1); write(end); }
        else if (way === "next") { write(value); const end = top.get.call(this); if (end !== before) requestAnimationFrame(() => { if (top.get.call(this) === end) { write(end - 1); write(end); } }); }
        else if (way === "loop") { write(value); again((want, ask) => { if (want.asks > 60) return false; ask(); return true; }); }
        else if (way === "third") { write(value); again((want, ask) => { if (want.asks > 60) return false; if (want.asks % 3 === 2) ask(); return true; }); }
        else if (way === "late") { write(value); again((want, ask) => { const age = performance.now() - want.at; if (age > 120 && !want.once) { want.once = true; ask(); } if (age > 300 && !want.twice) { want.twice = true; ask(); return false; } return true; }); }
        else if (way === "after") { write(value); again((want) => { if (want.asks > 3) return false; window.askLater?.(); return true; }); }
        else if (way === "nudge") { write(value); const end = top.get.call(this); if (end !== before) requestAnimationFrame(() => { if (top.get.call(this) === end) { write(end - 1); requestAnimationFrame(() => { if (top.get.call(this) === end - 1) write(end); }); } }); }
        else write(value);
        if (on) writes.push(`${Date.now()} W set ${Math.round(value)} ${Math.round(before)}>${Math.round(top.get.call(this))} of ${this.scrollHeight}/${this.clientHeight} ${where()}`);
      },
    });
    list.scrollTo = function (...args) {
      const before = top.get.call(this);
      scrollTo.apply(this, args);
      if (on) writes.push(`${Date.now()} W to ${Math.round(args[0]?.top ?? args[1])} ${Math.round(before)}>${Math.round(top.get.call(this))} of ${this.scrollHeight}/${this.clientHeight} ${where()}`);
    };
    list.addEventListener("scroll", () => on && writes.push(`${Date.now()} S ${Math.round(top.get.call(list))}`));
    list.addEventListener("scrollend", () => on && writes.push(`${Date.now()} E ${Math.round(top.get.call(list))}`));
    for (const [name, css] of [["before", ".chat-transcript::before{display:none!important}"], ["gutter", ".chat-transcript{scrollbar-gutter:auto!important}"], ["thin", ".chat-transcript{scrollbar-width:auto!important;scrollbar-color:auto!important}"], ["anchor", ".chat-transcript{overflow-anchor:auto!important}"], ["head", "[data-testid=sticky-prompt]{display:none!important}"]]) {
      if (plan.get(name) !== "off") continue;
      const sheet = document.createElement("style");
      sheet.textContent = css;
      document.head.append(sheet);
    }
    if (plan.get("cure") === "off") document.documentElement.dataset.os = "none";
    if (plan.get("calm") === "on") {
      const sheet = document.createElement("style");
      sheet.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
      document.head.append(sheet);
    }
    if (plan.get("flat") === "on") {
      const sheet = document.createElement("style");
      sheet.textContent = "*,*::before,*::after{will-change:auto!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;transform:none!important;contain:none!important}";
      document.head.append(sheet);
    }
    {
      // Asks once more after the frame's own layout, as a ResizeObserver does.
      const probe = document.createElement("i");
      probe.style.cssText = "position:fixed;left:-99px;top:0;width:10px;height:1px";
      document.body.append(probe);
      let wide = false;
      window.askLater = () => { wide = !wide; probe.style.width = wide ? "12px" : "10px"; };
      new ResizeObserver(() => {
        const want = window.askFor;
        if (!want || top.get.call(list) !== want.end) return;
        top.set.call(list, want.end > 0 ? want.end - 1 : 1);
        top.set.call(list, want.end);
      }).observe(probe);
    }
    let last = "";
    const watch = () => {
      if (on) {
        const now = `${Math.round(top.get.call(list))} of ${list.scrollHeight}/${list.clientHeight}${one("jump-latest") ? " latest" : ""}${one("sticky-prompt") ? " header" : ""}${document.querySelector(".chat-queue") ? " queue" : ""}`;
        if (now !== last) writes.push(`${Date.now()} F ${now}`);
        last = now;
      }
      requestAnimationFrame(watch);
    };
    watch();
    // A chat as long as the walk's by then.
    const words = (n, seed) => Array.from({ length: n }, (_, i) => ["the", "window", "keeps", "its", "place", "while", "an", "answer", "grows"][(i * 7 + seed) % 9]).join(" ");
    for (let i = 0; i < 9; i += 1) {
      const id = `old-${i}`;
      send([
        ev.turnStarted(id),
        ev.user(`${id}-user`, `/echo ${words(4 + i, i)}`),
        ...(i % 2 ? [ev.toolCall(`${id}-tool`, { title: `Run ls -la ${i}`, status: "completed" })] : []),
        ev.message(`${id}-answer`, `${words(30 + i * 22, i)}.`),
        ev.messageDone(`${id}-answer`),
        ev.turnEnded(id, i === 8 ? "cancelled" : "end_turn", { durationMs: 1200 + i }),
      ]);
      await sleep(40);
    }
    // Marks of the content's own height beside it: what is painted can be read off a picture.
    const inner = one("virtual-transcript");
    const marks = document.createElement("div");
    marks.style.cssText = "position:absolute;left:0;top:0;bottom:0;width:44px;overflow:hidden;pointer-events:none;z-index:5";
    for (let y = 0; y < 12000; y += 25) {
      const mark = document.createElement("span");
      mark.textContent = y % 50 ? "-" : String(y);
      mark.style.cssText = `position:absolute;left:2px;top:${y}px;font:600 10px/10px ui-monospace,monospace;color:#c00`;
      marks.append(mark);
    }
    if (plan.get("marks") !== "off") inner.append(marks);
    const input = one("composer-input");
    const put = (text) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const press = async (text) => {
      put(text);
      const button = await until("Send", () => {
        const found = one("composer-send");
        return found && !found.disabled ? found : null;
      });
      button.click();
      await until("the box to be empty", () => one("composer-input")?.value === "", 4000);
    };
    // As the core tells it: on its way, started, its words, and the queue behind it.
    let queued = [];
    let turn = 0;
    const session = (status, more = {}) => ev.session({ status, queue_held: false, queue_wait: queued.length ? { reason: "working" } : null, ...more });
    let running = null;
    async function answer(id, text) {
      running = id;
      send([session("running", { sending: { prompt_id: id, text, parts: [{ type: "text", text }], created_at: Date.now() } })]);
      await sleep(18);
      send([ev.turnStarted(`turn-${id}`, id), ev.user(`user-${id}`, text), session("running")]);
      const slow = text.startsWith("/slow");
      const parts = slow ? SLOW.match(/.{1,16}/gs) : [text.replace("/echo ", "")];
      for (const part of parts) {
        await sleep(slow ? 78 : 5);
        send([ev.message(`answer-${id}`, part)]);
      }
      send([ev.messageDone(`answer-${id}`), ev.turnEnded(`turn-${id}`, "end_turn", { durationMs: 4700 })]);
      running = null;
      const next = queued.shift();
      if (next) {
        send([ev.lifecycle(next.id, "started")]);
        void answer(next.id, next.text);
      } else send([session("ready")]);
    }
    shell.handlers.send = async (_chat, text) => {
      const id = `p-${(turn += 1)}`;
      if (running) {
        queued.push({ id, text });
        setTimeout(() => send([{ type: "prompt_lifecycle", prompt_id: id, state: "queued", preview: text, held: false }, session("running")]), 6);
        return { prompt_id: id, queued: true };
      }
      setTimeout(() => void answer(id, text), 8);
      return { prompt_id: id, queued: false };
    };
    const wheel = async (lines, times) => {
      window.wheelDone = false;
      say(`WHEEL ${lines} ${times}`);
      await until("the wheel", () => window.wheelDone, 8000);
    };
    const left = () => list.scrollHeight - top.get.call(list) - list.clientHeight;
    const read = async () => {
      const how = plan.get("read") ?? "full";
      if (how === "wheel") {
        await wheel(4, 14);
        await sleep(350);
        for (let i = 0; i < 6 && left() > 1; i += 1) await wheel(-6, 14);
        await sleep(350);
        writes.push(`${Date.now()} N wheel left ${left()}`);
        return;
      }
      if (how === "zero" || how === "near") {
        list.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
        const end = top.get.call(list);
        list.scrollTop = how === "zero" ? 0 : end - 200;
        await sleep(200);
        list.scrollTop = list.scrollHeight;
        await sleep(200);
        return;
      }
      if (how === "steps") {
        // The same steps, without going to the top first.
        list.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
        for (const step of [-300, -300, 300, 300, 40]) { list.scrollTop += step; await frame(); await sleep(0); await frame(); }
        await sleep(200);
        return;
      }
      list.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
      list.scrollTop = 0;
      for (let i = 0; i < 200; i += 1) {
        await frame();
        await sleep(0);
        await frame();
        if (list.scrollHeight - list.scrollTop - list.clientHeight < 2) break;
        list.scrollTop += Math.max(100, list.clientHeight * 0.7);
      }
      one("jump-latest")?.click();
      await frame();
      await sleep(0);
    };
    on = true;
    say(`${Date.now()} BEGIN`);
    await sleep(300);
    const note = (what) => writes.push(`${Date.now()} N ${what}`);
    const key = (name) => list.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    if (plan.get("act") === "jumps") {
      // The app's own jumps, each left to rest: both ends by key, the button, a page.
      list.focus();
      for (const name of ["Home", "End", "Home", "latest", "Home", "End"]) {
        note(name);
        if (name === "latest") (await until("Latest", () => one("jump-latest"))).click();
        else key(name);
        await sleep(700);
      }
    }
    if (plan.get("act") === "bare") {
      // Any scroller: moved by itself, then in one frame another content and another place.
      const pane = document.createElement("div");
      pane.style.cssText = "position:fixed;left:300px;top:60px;width:500px;height:400px;overflow:auto;background:#fff;z-index:99;border:1px solid #c00";
      const fill = (n, tint) => { pane.innerHTML = Array.from({ length: n }, (_, i) => `<p style="margin:0;height:40px;background:${i % 2 ? tint : "#fff"}">${tint} row ${i}</p>`).join(""); };
      fill(60, "#cfe"); document.body.append(pane);
      const tell = () => writes.push(`${Date.now()} F ${Math.round(pane.scrollTop)} of ${pane.scrollHeight}/${pane.clientHeight}`);
      inner.style.display = "none";
      await sleep(500);
      note("by itself to 1200"); pane.scrollTop = 1200; tell(); await sleep(600);
      note("more content and the start, at once"); await frame(); fill(90, "#fec"); pane.scrollTop = 0; tell(); await sleep(1500);
      note("by itself to 900"); pane.scrollTop = 900; tell(); await sleep(600);
      note("less content and 100, at once"); await frame(); fill(40, "#cef"); pane.scrollTop = 100; tell(); await sleep(1500);
      note("the same content and 500"); await frame(); pane.scrollTop = 500; tell(); await sleep(900);
    }
    for (let round = 0; round < Number(plan.get("rounds") ?? 2); round += 1) {
      reading = true;
      if (plan.get("read") !== "off") await read();
      reading = false;
      writes.push(`${Date.now()} N round ${round}: send`);
      await press("/slow while a prompt waits behind it");
      if (plan.get("queue") !== "off") await press("/echo queued behind a turn");
      writes.push(`${Date.now()} N round ${round}: sent`);
      await until("the turn's end", () => running === null && queued.length === 0, 15000);
      await sleep(500);
    }
    say(`${Date.now()} END`);
    on = false;
    for (let i = 0; i < writes.length; i += 200) say(writes.slice(i, i + 200).join("\n"));
    say("DONE");
    window.stallWrites = writes;
    window.stallDone = true;
  }
  window.addEventListener("error", (event) => say(`ERROR ${event.message}`));
  window.addEventListener("unhandledrejection", (event) => say(`REJECTED ${event.reason?.stack ?? event.reason}`));
  const start = () => run().catch((error) => { say(`FAILED ${error} ${error.stack ?? ""}`); say("DONE"); window.stallDone = true; });
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start);
})();
