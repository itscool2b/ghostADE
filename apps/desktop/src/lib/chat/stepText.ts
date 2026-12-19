import type { ToolItem } from "./transcript";

/** The drivers store pixels separately. Suppress encoded data from older events or tools
 * that put pixels into ordinary text fields. This affects presentation only. */
export function withoutBinary(text: string, image = false): string {
  const cleaned = text
    .replace(/data:image\/[\w.+-]+;base64,[a-z\d+/=_-]+/gi, "Image data omitted")
    .replace(
      /("(?:b64_json|base64|image_data|data)"\s*:\s*")[a-z\d+/=_-]{128,}/gi,
      "$1Image data omitted",
    )
    .replace(/(?:iVBORw0KGgo|\/9j\/|UklGR|R0lGOD)[a-z\d+/=_-]{128,}/gi, "Image data omitted");
  return image ? cleaned.replace(/[a-z\d+/=_-]{384,}/gi, "Image data omitted") : cleaned;
}

/** Diagnostics already pass through the native redactor. Guard pasted command output,
 * older history and tool messages before showing a short reason or an expanded detail. */
export function diagnosticText(text: string): string {
  return withoutBinary(text, true)
    .replace(
      /((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic)\s+)?[^\s"',}]+/gi,
      "$1[redacted]",
    )
    .replace(/(\b(?:bearer|basic)\s+)[a-z\d._~+/=-]{8,}/gi, "$1[redacted]")
    .replace(
      /(--(?:token|password|api[_-]?key|secret)\s+)(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi,
      "$1[redacted]",
    )
    .replace(
      /((?:token|password|passwd|api[_-]?key|secret|cookie)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      "$1[redacted]",
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z\d_-]{12,}/gi, "[redacted]");
}

/** A short, fixed reason keeps a closed failure useful without quoting private output. */
export function failureReason(tool: ToolItem): string | null {
  for (const entry of tool.content.slice(0, 8)) {
    if (entry.type === "diff") continue;
    const output = (entry.type === "text" ? entry.text : entry.output).slice(-2048);
    if (/\b(permission denied|access (?:is )?denied|eacces|eperm)\b/i.test(output))
      return "Permission denied";
    if (/\b(command not found|not recognized as (?:an internal|the name))\b/i.test(output))
      return "Command not found";
    if (/\b(no such file|file not found|enoent)\b/i.test(output)) return "File not found";
    if (/\b(timed? out|timeout|etimedout)\b/i.test(output)) return "Timed out";
    if (/\b(unauthorized|authentication required|not signed in)\b/i.test(output))
      return "Sign-in required";
    if (/\b(no space left|disk full|enospc)\b/i.test(output)) return "Disk full";
    if (entry.type === "terminal" && entry.exit_code) return "Exit code " + entry.exit_code;
  }
  return null;
}
