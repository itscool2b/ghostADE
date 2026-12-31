/**
 * Called only after the link has been authenticated. Larger requests are reserved for a
 * single send with inline files. A batch and all non-file content keep the ordinary cap.
 */
const ORDINARY = 256 * 1024;
const UPLOAD = 2 * 1024 * 1024;
const TOTAL = 1024 * 1024;

type Read = { body: unknown } | { status: 400 | 413 };
const large = { status: 413 } as const;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function inlineBytes(body: unknown) {
  if (
    !record(body) ||
    body.method !== "tools/call" ||
    !record(body.params) ||
    body.params.name !== "send" ||
    !record(body.params.arguments)
  )
    return 0;
  const files = body.params.arguments.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > 8) return 0;
  let encoded = 0;
  let decoded = 0;
  for (const file of files) {
    if (
      !record(file) ||
      typeof file.base64 !== "string" ||
      !file.base64 ||
      /[^A-Za-z0-9+/=]/.test(file.base64)
    )
      return 0;
    encoded += file.base64.length;
    try {
      decoded += atob(file.base64).length;
    } catch {
      return 0;
    }
    if (decoded > TOTAL) return 0;
  }
  return encoded;
}

export async function readMcp(request: Request, maySendFiles: boolean): Promise<Read> {
  const cap = UPLOAD;
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > cap) {
        await reader.cancel().catch(() => {});
        return large;
      }
      text += decoder.decode(value, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    if (bytes > ORDINARY && (!maySendFiles || bytes - inlineBytes(body) > ORDINARY)) return large;
    return { body };
  } catch {
    return bytes > ORDINARY ? large : { status: 400 };
  } finally {
    reader.releaseLock();
  }
}
