/** Stateless requests use MCP 2026-07-28. Old clients still initialize and speak the
 * version they selected. The relay checks mirrored HTTP fields before calling the host. */

import skillText from "../../web/public/skill.md";
import { card, cardText } from "./chat-card";
import {
  APPS,
  createTask,
  formFor,
  record,
  resultOf,
  type State,
  snapshot,
  submit,
  TASKS,
  taskRequest,
} from "./mcp-state";

export const MODERN = "2026-07-28";
export const EARLIER = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION = "io.modelcontextprotocol/protocolVersion";
const CLIENT = "io.modelcontextprotocol/clientCapabilities";
const SERVER = "io.modelcontextprotocol/serverInfo";
const EVENTS = "io.modelcontextprotocol/events";
const activity = {
  name: "activity",
  description: "Updates about work followed by this link.",
  delivery: ["poll"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: {
    type: "object",
    properties: {
      kind: { type: "string" },
      chat: { type: ["string", "null"] },
      summary: { type: "string" },
      url: { type: ["string", "null"] },
    },
  },
};
const SKILLS = "io.modelcontextprotocol/skills";
const skillUri = "skill://ghost/SKILL.md";
const info = { name: "ghost", title: "Ghost ADE", version: "2.0.0" };

function decoded(value: string | null) {
  if (!value?.startsWith("=?base64?")) return value;
  const match = /^=\?base64\?([a-zA-Z0-9+/]*={0,2})\?=$/.exec(value);
  if (!match) return null;
  try {
    const encoded = match[1] ?? "";
    const binary = atob(encoded);
    if (btoa(binary) !== encoded) return null;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(binary, (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

function failure(id: unknown, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0", id, error: { code, message, data } };
}

/** Null means this is a legacy request, including a legacy batch. */
export function inspect(headers: Headers, body: unknown) {
  const version = headers.get("Mcp-Protocol-Version");
  const supplied = !!version && !EARLIER.includes(version);
  const declares = (item: unknown) =>
    record(item) &&
    (item.method === "server/discover" ||
      (record(item.params) && record(item.params._meta) && VERSION in item.params._meta));
  if (!supplied && !(Array.isArray(body) ? body.some(declares) : declares(body))) return null;
  if (
    !record(body) ||
    body.jsonrpc !== "2.0" ||
    typeof body.method !== "string" ||
    (typeof body.id !== "string" && typeof body.id !== "number")
  ) {
    return { error: failure(null, -32600, "Invalid request") };
  }
  const { id, method } = body;
  const params = record(body.params) ? body.params : {};
  const meta = record(params._meta) ? params._meta : {};
  const requested = meta[VERSION];
  const task = ["tasks/get", "tasks/cancel", "tasks/update"].includes(method);
  const named =
    task ||
    method === "resources/read" ||
    method === "tools/call" ||
    method === "prompts/get" ||
    ["events/poll", "events/stream", "events/subscribe", "events/unsubscribe"].includes(method);
  const name = task ? params.taskId : method === "resources/read" ? params.uri : params.name;
  if (
    !version ||
    version !== requested ||
    headers.get("Mcp-Method") !== method ||
    (named && (typeof name !== "string" || decoded(headers.get("Mcp-Name")) !== name))
  ) {
    return { error: failure(id, -32020, "MCP headers must match the request body.") };
  }
  if (requested !== MODERN) {
    return {
      error: failure(id, -32022, "Unsupported protocol version", {
        requested,
        supported: [MODERN, ...EARLIER],
      }),
    };
  }
  if (!record(meta[CLIENT])) return { error: failure(id, -32602, "Missing client capabilities") };
  return { id, method, params, caps: meta[CLIENT] };
}

function complete(id: unknown, result: Record<string, unknown>, cache = false) {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      ...result,
      resultType: "complete",
      _meta: { [SERVER]: info, ...(record(result._meta) ? result._meta : {}) },
      ...(cache ? { ttlMs: 0, cacheScope: "private" } : {}),
    },
  };
}

async function skill() {
  const bytes = new TextEncoder().encode(skillText);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const digest = `sha256:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const description =
    /^description: (.+)$/m.exec(skillText)?.[1]?.trim() ?? "Use Ghost's coding agents.";
  return {
    uri: skillUri,
    frontmatter: { name: "ghost", description },
    resources: [{ uri: skillUri, digest, size: bytes.length }],
  };
}

type Modern = NonNullable<ReturnType<typeof inspect>>;

/** Resources are the public skill bundled with this release. No file path comes from the caller. */
export async function respond(
  call: Modern,
  instructions: string,
  version: number,
  state: State,
  names: string[],
  origin: string,
) {
  if (call.error) return call.error;
  const { id, method, params, caps } = call;
  const tool = state.run;
  const ext = record(caps.extensions) ? caps.extensions : {};
  const tasks = version >= 7 && record(ext[TASKS]);
  const forms =
    version >= 7 &&
    record(caps.elicitation) &&
    record(caps.elicitation.form) &&
    names.includes("answer");
  const apps = version >= 7 && record(ext[APPS]);
  const cardTools = ["read", "wait", "task", "send", "stop", "look"];
  switch (method) {
    case "server/discover":
      return complete(
        id,
        {
          supportedVersions: [MODERN, ...EARLIER],
          capabilities: {
            tools: {},
            resources: {},
            extensions: {
              [SKILLS]: {},
              ...(version >= 7 ? { [EVENTS]: {}, [TASKS]: {}, [APPS]: {} } : {}),
            },
          },
          instructions,
        },
        true,
      );
    case "tools/list":
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const args = record(params.arguments) ? params.arguments : {};
      const mayAsk = forms && ["read", "wait", "answer"].includes(name);
      if (method === "tools/call" && ("requestState" in params || "inputResponses" in params)) {
        if (!mayAsk || typeof args.chat !== "string")
          return failure(id, -32602, "Unknown question");
        const result = await submit(
          state,
          args.chat,
          name,
          params.requestState,
          params.inputResponses,
        );
        if (!result)
          return failure(id, -32602, "That question has expired or was already answered.");
        const { ghostChat: _, ...answer } = result;
        return complete(id, answer);
      }
      const reply = await tool();
      const result = resultOf(reply);
      if (!result) return reply;
      if (method === "tools/list") {
        if (apps && Array.isArray(result.tools))
          result.tools = result.tools.map((entry: unknown) =>
            record(entry) && typeof entry.name === "string" && cardTools.includes(entry.name)
              ? {
                  ...entry,
                  _meta: {
                    ...(record(entry._meta) ? entry._meta : {}),
                    ui: { resourceUri: card.uri },
                  },
                }
              : entry,
          );
        return complete(id, result, true);
      }
      const { ghostChat: chat, ...answer } = result;
      // Only the computer names the chat. Never turn text in a model's answer into a handle.
      const mayTask = tasks && ["task", "wait"].includes(name);
      if (
        answer.isError ||
        typeof chat !== "string" ||
        !(mayAsk || mayTask || (apps && cardTools.includes(name)))
      )
        return complete(id, answer);
      const view = await snapshot(tool, chat, apps && !mayTask);
      if (!view) return complete(id, answer);
      if (mayTask) {
        const task = await createTask(state, view);
        if (task) return { jsonrpc: "2.0", id, result: { ...task, _meta: { [SERVER]: info } } };
      }
      if (mayAsk) {
        const form = await formFor(state, view, name);
        if (form)
          return {
            jsonrpc: "2.0",
            id,
            result: { ...form, resultType: "input_required", _meta: { [SERVER]: info } },
          };
      }
      if (apps) {
        const host = await state.storage.get<string>("id");
        const url =
          host && /^[A-Za-z0-9_-]{22}$/.test(host) && /^[-_a-zA-Z0-9]{1,128}$/.test(chat)
            ? origin + "/remote#chat=" + host + "." + chat
            : undefined;
        const { form: _, ...presentation } = view;
        answer._meta = {
          ghost: {
            ...presentation,
            url,
            stop: names.includes("stop"),
            steer: names.includes("send"),
          },
        };
      }
      return complete(id, answer);
    }
    case "tasks/get":
    case "tasks/update":
    case "tasks/cancel": {
      if (!tasks)
        return failure(id, -32021, "Missing required client capability", {
          requiredCapabilities: { extensions: { [TASKS]: {} } },
        });
      const result = await taskRequest(state, method, params, forms);
      return result
        ? complete(id, result)
        : failure(id, -32602, "Unknown task or action unavailable");
    }
    case "events/list":
      return version >= 7
        ? complete(
            id,
            {
              events: [
                names.includes("wake_me")
                  ? { ...activity, delivery: ["poll", "webhook"] }
                  : activity,
              ],
            },
            true,
          )
        : failure(id, -32601, "Method not found");
    case "events/subscribe":
    case "events/unsubscribe": {
      if (version < 7) return failure(id, -32601, "Method not found");
      if (params.name !== "activity")
        return failure(id, -32023, "Unknown event", { kind: "event" });
      if (!names.includes("wake_me"))
        return failure(id, -32024, "This link cannot register callbacks");
      const { cursor, ttlMs, maxAgeMs, delivery } = params;
      const remove = method === "events/unsubscribe";
      if (
        (params.arguments !== undefined &&
          (!record(params.arguments) || Object.keys(params.arguments).length !== 0)) ||
        !record(delivery) ||
        typeof delivery.url !== "string" ||
        delivery.url.length > 2048 ||
        !delivery.url.startsWith("https://") ||
        (!remove &&
          (delivery.mode !== "webhook" ||
            typeof delivery.secret !== "string" ||
            !/^whsec_[a-zA-Z0-9+/]{32,86}={0,2}$/.test(delivery.secret) ||
            (cursor != null && (typeof cursor !== "string" || !/^\d{1,19}$/.test(cursor))) ||
            (ttlMs != null && (!Number.isSafeInteger(ttlMs) || Number(ttlMs) < 1)) ||
            (maxAgeMs !== undefined && (!Number.isSafeInteger(maxAgeMs) || Number(maxAgeMs) < 0))))
      )
        return failure(id, -32602, "Invalid webhook request");
      // The computer proves the address against the sign-in and sends every delivery.
      // Never store a callback URL, secret or challenge in the relay.
      const subscription = remove
        ? { url: delivery.url, remove: true }
        : { url: delivery.url, secret: delivery.secret, cursor, ttlMs, maxAgeMs };
      const answer = resultOf(await tool("wake_me", { subscription }));
      const item: unknown = answer && Array.isArray(answer.content) ? answer.content[0] : undefined;
      if (!answer || !record(item) || typeof item.text !== "string")
        return failure(id, -32603, "The computer is unavailable");
      if (answer.isError) {
        switch (item.text) {
          case "invalid":
            return failure(id, -32602, "Invalid webhook request");
          case "missing":
            return failure(id, -32023, "Unknown subscription", { kind: "subscription" });
          case "busy":
            return failure(id, -32025, "Try again later");
          case "challenge_failed":
          case "connection_refused":
          case "timeout":
          case "http_4xx":
          case "http_5xx":
            return failure(id, -32027, "Callback verification failed", { reason: item.text });
          default:
            return failure(id, -32024, "Use the verified client's HTTPS host or poll for activity");
        }
      }
      if (remove) return complete(id, {});
      try {
        const registered: unknown = JSON.parse(item.text);
        if (
          record(registered) &&
          typeof registered.id === "string" &&
          typeof registered.refreshBefore === "string" &&
          typeof registered.cursor === "string"
        ) {
          return complete(id, registered);
        }
      } catch {
        // The rest of a tool's answer is never part of a protocol error.
      }
      return failure(id, -32603, "The computer could not register this subscription");
    }
    case "events/poll": {
      if (version < 7) return failure(id, -32601, "Method not found");
      const { cursor, maxEvents, maxAgeMs } = params;
      if (
        params.name !== "activity" ||
        (params.arguments !== undefined &&
          (!record(params.arguments) || Object.keys(params.arguments).length !== 0)) ||
        (cursor != null && (typeof cursor !== "string" || !/^\d{1,19}$/.test(cursor))) ||
        (maxEvents !== undefined && (!Number.isSafeInteger(maxEvents) || Number(maxEvents) < 1)) ||
        (maxAgeMs !== undefined && (!Number.isSafeInteger(maxAgeMs) || Number(maxAgeMs) < 0))
      ) {
        return failure(id, -32602, "Invalid poll parameters");
      }
      const reply = await tool("inbox", { events: { cursor, maxEvents, maxAgeMs } });
      if (record(reply) && record(reply.result) && Array.isArray(reply.result.content)) {
        const item: unknown = reply.result.content[0];
        if (record(item) && typeof item.text === "string") {
          if (reply.result.isError) return failure(id, -32603, item.text);
          try {
            const page: unknown = JSON.parse(item.text);
            if (record(page) && Array.isArray(page.events) && typeof page.cursor === "string") {
              return complete(id, {
                events: page.events,
                cursor: page.cursor,
                hasMore: page.hasMore === true,
              });
            }
          } catch {
            /* An older computer has only the plain inbox. */
          }
        }
      }
      return failure(id, -32603, "Ghost could not read activity.");
    }
    case "resources/list":
      return complete(
        id,
        {
          resources: [
            { uri: skillUri, name: "Ghost", mimeType: "text/markdown" },
            ...(apps ? [card] : []),
          ],
        },
        true,
      );
    case "resources/templates/list":
      return complete(id, { resourceTemplates: [] }, true);
    case "resources/read":
      if (apps && params.uri === card.uri)
        return complete(id, { contents: [{ ...card, text: cardText }] }, true);
      if (params.uri !== skillUri) return failure(id, -32602, "Unknown resource");
      return complete(
        id,
        { contents: [{ uri: skillUri, mimeType: "text/markdown", text: skillText }] },
        true,
      );
    case "skills/list":
      return complete(id, { skills: [await skill()] }, true);
    case "skills/get":
      if (params.uri !== skillUri) return failure(id, -32602, "Unknown skill");
      return complete(id, { skill: await skill() }, true);
    default:
      return failure(id, -32601, "Method not found");
  }
}
