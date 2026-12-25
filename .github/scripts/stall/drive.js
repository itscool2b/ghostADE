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
    const where = () => (new Error().stack ?? "").split("\n").slice(2, 7).map((l) => l.replace(/https?:\/\/[^/]+\//, "").replace(/\?[^:]*/, "").trim()).join(" < ");
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get() { return top.get.call(this); },
      set(value) {
        const before = top.get.call(this);
        top.set.call(this, value);
        if (on) writes.push(`${Date.now()} W set ${Math.round(value)} ${Math.round(before)}>${Math.round(top.get.call(this))} of ${this.scrollHeight}/${this.clientHeight} ${where()}`);
      },
    });
    const scrollTo = Element.prototype.scrollTo;
    list.scrollTo = function (...args) {
      const before = top.get.call(this);
      scrollTo.apply(this, args);
      if (on) writes.push(`${Date.now()} W to ${Math.round(args[0]?.top ?? args[1])} ${Math.round(before)}>${Math.round(top.get.call(this))} of ${this.scrollHeight}/${this.clientHeight} ${where()}`);
    };
    list.addEventListener("scroll", () => on && writes.push(`${Date.now()} S ${Math.round(top.get.call(list))}`));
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
      const parts = slow ? SLOW.match(/.{1,8}/gs) : [text.replace("/echo ", "")];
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
    const read = async () => {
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
    for (let round = 0; round < Number(plan.get("rounds") ?? 2); round += 1) {
      if (plan.get("read") !== "off") await read();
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
