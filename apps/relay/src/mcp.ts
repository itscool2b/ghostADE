/** Stateless requests use MCP 2026-07-28. Old clients still initialize and speak the
 * version they selected. The relay checks mirrored HTTP fields before calling the host. */
import skillText from "../../web/public/skill.md";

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

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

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
  const named =
    method === "resources/read" ||
    method === "tools/call" ||
    method === "prompts/get" ||
    ["events/poll", "events/stream", "events/subscribe", "events/unsubscribe"].includes(method);
  const name = method === "resources/read" ? params.uri : params.name;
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
  return { id, method, params };
}

function complete(id: unknown, result: Record<string, unknown>, cache = false) {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      ...result,
      resultType: "complete",
      _meta: { [SERVER]: info },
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
  tool: (events?: Record<string, unknown>) => Promise<unknown>,
) {
  if (call.error) return call.error;
  const { id, method, params } = call;
  switch (method) {
    case "server/discover":
      return complete(
        id,
        {
          supportedVersions: [MODERN, ...EARLIER],
          capabilities: {
            tools: {},
            resources: {},
            extensions: { [SKILLS]: {}, ...(version >= 7 ? { [EVENTS]: {} } : {}) },
          },
          instructions,
        },
        true,
      );
    case "tools/list":
    case "tools/call": {
      const reply = await tool();
      if (record(reply) && record(reply.result))
        return complete(id, reply.result, method === "tools/list");
      return reply;
    }
    case "events/list":
      return version >= 7
        ? complete(id, { events: [activity] }, true)
        : failure(id, -32601, "Method not found");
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
      const reply = await tool({ cursor, maxEvents, maxAgeMs });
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
        { resources: [{ uri: skillUri, name: "Ghost", mimeType: "text/markdown" }] },
        true,
      );
    case "resources/templates/list":
      return complete(id, { resourceTemplates: [] }, true);
    case "resources/read":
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
