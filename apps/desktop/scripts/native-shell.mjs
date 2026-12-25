/**
 * The native shell, made up, so that a check can open the app itself (`/`) and not a preview of one of
 * its screens. It goes into the page before anything else, `context.addInitScript(shell, profile)`, so
 * it leans on nothing in this file. Whatever else the app asks for is refused in words.
 *
 * What the profile has:
 * - `seen`: the tour's stops it has seen, every one of them if left out. `walked`: those it flew.
 * - `record`: what What's new has shown it, a version and the numbers of the changes.
 * - `completed`: setup is behind it.
 * - `chats`: their titles by id. They are in one project, and no agent runs in them.
 * - `late`: the database is slow to open, and the chats are not read before `opened()`.
 *
 * In the page `tourSeen()` is what the profile has seen by now, `notified(id)` is a press on that
 * chat's notification, and `asked` counts what the app asked for, by name.
 */
export function shell({
  seen,
  walked = [],
  record = { version: "0.29.2", changes: [] },
  completed = true,
  chats = {},
  late = false,
}) {
  localStorage.setItem("ghost.tour-walked.local", JSON.stringify(walked));
  // WebKit has no page to read a bare path against here, so the address is whole.
  const module = (path) => import(new URL(path, location.href).href);
  let saved;
  const setup = async () => {
    const { DEFAULT_GENERAL } = await module("/src/lib/setup.ts");
    const { TOUR_STOPS } = await module("/src/lib/tour/stops.ts");
    saved ??= {
      revision: 1,
      step: completed ? "project" : "welcome",
      motion: "full",
      appearance: "light",
      theme: "aura",
      text_size: "default",
      completed,
      first_project_id: null,
      tour_seen: seen ?? TOUR_STOPS.map((stop) => stop.id),
      general: DEFAULT_GENERAL,
    };
    return { preferences: saved, cold_start: false, notice: null };
  };
  const change = (action) => {
    if (action.type === "visit") return { step: action.step };
    if (action.type === "finish") return { completed: true };
    if (action.type === "restart") return { completed: false, step: "welcome" };
    if (action.type === "tour_seen")
      return { tour_seen: [...new Set([...saved.tour_seen, ...action.stops])] };
    return {};
  };
  const listed = Object.entries(chats).map(([id, title]) => ({
    id,
    title,
    agent_id: "claude",
    agent_name: "Claude Code",
    folder: "C:/Projects/shop",
    folder_state: "ready",
    status: "stopped",
    needs_attention: false,
    created_at: 1,
    updated_at: 1,
  }));
  const project = {
    id: "shop",
    name: "shop",
    color: null,
    default_agent: null,
    default_model: null,
    folders: [{ id: "folder", project_id: "shop", path: "C:/Projects/shop", available: true }],
    created_at: 1,
    updated_at: 1,
  };
  const demo = {
    id: "mock",
    name: "Demo agent",
    description: "",
    availability: { state: "ready", version: "1.0.0", path: "" },
    launch: "",
    needs_download: false,
    last_verified: "",
  };
  const database = new Promise((opened) => {
    window.opened = opened;
    if (!late) opened();
  });
  let pressed = null;
  window.tourSeen = () => saved.tour_seen;
  // A notification that is pressed brings its window to the front, which then asks for its chat.
  window.notified = (id) => {
    pressed = id;
    window.dispatchEvent(new Event("focus"));
  };
  const answers = {
    app_info: () => ({
      app_version: "0.30.0",
      os: "windows",
      os_version: "",
      arch: "x86_64",
      profile: { id: "local", kind: "local", display_name: "Local", created_at: 1 },
      glass: "none",
      launch: { type: "normal" },
      notices: [],
      recovery_notice: null,
      fatal: null,
      media: false,
    }),
    setup_snapshot: setup,
    setup_apply: async ({ action }) => {
      await setup();
      saved = { ...saved, ...change(action), revision: saved.revision + 1 };
      return setup();
    },
    whats_new_status: () => ({ current: "0.30.0", seen: record, moved_from: null }),
    whats_new_seen: () => null,
    launch_cache: () => ({ chats: null, workspace: null }),
    agents_list: () => [demo],
    agents_refresh: () => [demo],
    chats_list: () => database.then(() => listed),
    workspace_snapshot: () =>
      database.then(() => ({
        projects: listed.length > 0 ? [project] : [],
        chats: listed.map((chat) => ({
          chat,
          project_id: "shop",
          folder_id: "folder",
          pinned: false,
          archived: false,
        })),
      })),
    shell_take_navigation: () => {
      const id = pressed;
      pressed = null;
      return id;
    },
    window_ready: () => null,
    look_settled: () => null,
  };
  window.asked = {};
  let last = 0;
  const next = () => {
    last += 1;
    return last;
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: next,
    unregisterCallback: () => {},
    convertFileSrc: (path) => path,
    invoke: async (command, args) => {
      window.asked[command] = (window.asked[command] ?? 0) + 1;
      if (answers[command]) return answers[command](args);
      if (command.startsWith("plugin:event|")) return next();
      throw { code: "internal", message: `This shell has no ${command}.` };
    },
  };
}
