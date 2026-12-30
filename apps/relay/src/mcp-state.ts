/**
 * Per-computer handles only. Chat text, choices, credentials, tool input and answers
 * stay out of storage. Each read or action goes back through the live link and its
 * ordinary tool checks on the computer. Removing the link invalidates its handles.
 */
type Dict = Record<string, unknown>;
export const record = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export type Run = (name?: string, args?: Dict) => Promise<unknown>;
export const TASKS = "io.modelcontextprotocol/tasks";
export const APPS = "io.modelcontextprotocol/ui";
const DAY = 86_400_000;
const FIVE_MINUTES = 300_000;
const KEY = "mcp:handles";
type Pointer = {
  id: string;
  bot: string;
  chat: string;
  turn?: string;
  created: number;
  // For a form only. No label, message or choice text.
  form?: { request: string; field: "option" | "text"; source: string };
};
export type State = { storage: DurableObjectStorage; bot: string; run: Run };
const live = (entry: Pointer) => entry.created + (entry.form ? FIVE_MINUTES : DAY) > Date.now();
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(value);

export async function forgetHandles(storage: DurableObjectStorage, bots: Record<string, string>) {
  await storage.transaction(async (tx) => {
    const entries = await tx.get<Pointer[]>(KEY);
    if (!entries) return;
    const kept = entries.filter((entry) => live(entry) && Object.hasOwn(bots, entry.bot));
    if (kept.length !== entries.length) await tx.put(KEY, kept);
  });
}

async function issue({ storage, bot }: State, chat: string, turn?: string, form?: Pointer["form"]) {
  if (!identifier(chat) || (turn !== undefined && !identifier(turn))) return null;
  return storage.transaction(async (tx) => {
    const entries = ((await tx.get<Pointer[]>(KEY)) ?? []).filter(live);
    // Keep the same form id across polls. Two answers cannot consume it twice.
    const before = entries.find(
      (p) =>
        p.bot === bot &&
        p.chat === chat &&
        p.turn === turn &&
        p.form?.source === form?.source &&
        p.form?.request === form?.request,
    );
    if (before) return before;
    // Bounded as a whole and per link. At capacity the ordinary synchronous call still works.
    if (entries.length >= 128 || entries.filter((p) => p.bot === bot).length >= 32) return null;
    const pointer: Pointer = {
      id: crypto.randomUUID(),
      bot,
      chat,
      turn,
      created: Date.now(),
      form,
    };
    await tx.put(KEY, [...entries, pointer]);
    return pointer;
  });
}

async function lookup(
  { storage, bot }: State,
  id: unknown,
  consume?: { chat: string; source: string },
) {
  if (!identifier(id)) return;
  return storage.transaction(async (tx) => {
    const entries = (await tx.get<Pointer[]>(KEY)) ?? [];
    const p = entries.find((p) => p.bot === bot && p.id === id && live(p));
    if (!p) return;
    if (!consume) return p.form ? undefined : p;
    if (p.chat !== consume.chat || p.form?.source !== consume.source) return;
    await tx.put(
      KEY,
      entries.filter((other) => other.id !== id),
    );
    return p;
  });
}

export const resultOf = (reply: unknown) =>
  record(reply) && record(reply.result) ? reply.result : null;
const firstText = (answer: Dict | null) => {
  const item: unknown = answer && Array.isArray(answer.content) && answer.content[0];
  return record(item) && typeof item.text === "string" ? item.text : "";
};

type Snapshot = {
  chat: string;
  turn?: string;
  status: string;
  title: string;
  agent: string;
  last: string;
  files?: number;
  checks?: string;
  waiting: boolean;
  form?: Dict;
};
export async function snapshot(run: Run, chat: string, card = false): Promise<Snapshot | null> {
  const reply = resultOf(
    await run("read", { chat, snapshot: true, ...(card ? { card: true } : {}) }),
  );
  if (reply?.isError) return null;
  try {
    const data: unknown = JSON.parse(firstText(reply));
    if (
      !record(data) ||
      data.chat !== chat ||
      typeof data.status !== "string" ||
      !["completed", "failed", "cancelled", "working"].includes(data.status)
    )
      return null;
    return {
      chat,
      status: data.status,
      turn: identifier(data.turn) ? data.turn : undefined,
      title: typeof data.title === "string" ? data.title : "",
      agent: typeof data.agent === "string" ? data.agent : "",
      files:
        typeof data.files === "number" && Number.isSafeInteger(data.files) && data.files > 0
          ? data.files
          : undefined,
      checks:
        typeof data.checks === "string" &&
        /^(passed|failed|running|stopped|waiting|timed_out)$/.test(data.checks)
          ? data.checks
          : undefined,
      last: typeof data.last === "string" ? data.last : "",
      waiting: data.waiting === true,
      form: record(data.form) ? data.form : undefined,
    };
  } catch {
    return null;
  }
}

export async function createTask(state: State, view: Snapshot) {
  if (!view.turn || view.status !== "working") return;
  const pointer = await issue(state, view.chat, view.turn);
  if (!pointer) return;
  return { resultType: "task", ...progress(pointer), status: "working" };
}

function progress(p: Pointer) {
  return {
    taskId: p.id,
    createdAt: new Date(p.created).toISOString(),
    lastUpdatedAt: new Date().toISOString(),
    ttlMs: Math.max(0, p.created + DAY - Date.now()),
    pollIntervalMs: 5000,
  };
}

export async function formFor(state: State, view: Snapshot, source: string) {
  const form = view.form;
  if (
    !form ||
    !identifier(form.request) ||
    !view.waiting ||
    (form.field !== "option" && form.field !== "text") ||
    typeof form.message !== "string" ||
    !Array.isArray(form.options) ||
    !form.options.length ||
    form.options.length > 20
  )
    return;
  const pointer = await issue(state, view.chat, view.turn, {
    request: form.request,
    field: form.field,
    source,
  });
  if (!pointer) return;
  const input = {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: form.message,
      requestedSchema: {
        type: "object",
        properties: {
          choice: { type: "string", title: "Your answer", oneOf: form.options },
        },
        required: ["choice"],
      },
    },
  };
  return { requestState: pointer.id, inputRequests: { [pointer.id]: input } };
}

export async function submit(
  state: State,
  chat: string,
  source: string,
  key: unknown,
  responses: unknown,
) {
  if (!identifier(key) || !record(responses) || !Object.hasOwn(responses, key)) return null;
  const response = responses[key];
  if (!record(response) || !["accept", "decline", "cancel"].includes(String(response.action)))
    return null;
  const choice = record(response.content) ? response.content.choice : null;
  if (
    response.action === "accept" &&
    (typeof choice !== "string" || !choice || choice.length > 256)
  )
    return null;
  const p = await lookup(state, key, { chat, source });
  if (!p?.form) return null;
  if (response.action === "cancel")
    return { content: [{ type: "text", text: "The question is still open in Ghost." }] };
  return resultOf(
    await state.run("answer", {
      chat,
      request: p.form.request,
      in_form: true,
      wait: 0,
      ...(response.action === "accept" ? { [p.form.field]: choice } : {}),
    }),
  );
}

export async function taskRequest(state: State, method: string, params: Dict, forms: boolean) {
  const pointer = await lookup(state, params.taskId);
  if (!pointer) return null;
  const { chat, id } = pointer;
  if (method === "tasks/update") {
    if (!forms || !record(params.inputResponses)) return null;
    for (const key of Object.keys(params.inputResponses).slice(0, 8)) {
      const answer = await submit(state, chat, id, key, params.inputResponses);
      if (answer?.isError) return null;
    }
    return {};
  }
  const view = await snapshot(state.run, chat);
  const base = progress(pointer);
  if (!view) {
    return method === "tasks/get"
      ? {
          ...base,
          status: "working",
          statusMessage: "Waiting for the computer to report this turn.",
        }
      : null;
  }
  // A handle follows one turn only. An old cancellation must never act on the next one.
  const same = pointer.turn === view.turn;
  if (method === "tasks/cancel") {
    if (!same || view.status !== "working") return {};
    const stopped = resultOf(await state.run("stop", { chat }));
    return stopped && !stopped.isError ? {} : null;
  }
  if (!same)
    return {
      ...base,
      status: "completed",
      result: {
        resultType: "complete",
        content: [{ type: "text", text: "That turn has ended. A newer turn is now in this chat." }],
      },
    };
  if (view.status === "working") {
    const form = forms && (await formFor(state, view, id));
    return form
      ? { ...base, status: "input_required", inputRequests: form.inputRequests }
      : {
          ...base,
          status: "working",
          ...(view.waiting ? { statusMessage: "Waiting for an answer in Ghost." } : {}),
        };
  }
  if (view.status === "cancelled") return { ...base, status: "cancelled" };
  if (view.status === "failed")
    return {
      ...base,
      status: "failed",
      error: { code: -32603, message: "The turn failed. Open the chat for details." },
    };
  return {
    ...base,
    status: "completed",
    result: {
      resultType: "complete",
      content: [{ type: "text", text: view.last || "The turn finished." }],
    },
  };
}
