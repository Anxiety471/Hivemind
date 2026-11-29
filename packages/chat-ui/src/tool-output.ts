/** One run of output text; `error` tones stderr so a client can colour it apart from stdout. */
export type ToolOutputSection = { text: string; tone: "normal" | "error" };

export type ToolOutput = {
  sections: ToolOutputSection[];
  /** Set only for a shell result that exited non-zero. */
  exitCode?: number;
};

const SHELL_KEYS = new Set(["stdout", "stderr", "code", "exitCode"]);

/**
 * Turns a tool's text output into what a person reads: a shell result's stdout and stderr as
 * terminal text, JSON pretty-printed (also when the server cut it short), anything else as is.
 */
export function formatToolOutput(text: string): ToolOutput {
  const shell = parseShellEnvelope(text);
  if (shell) {
    const parts: ToolOutputSection[] = [
      { text: withoutFinalNewline(shell.stdout), tone: "normal" },
      { text: withoutFinalNewline(shell.stderr), tone: "error" },
    ];
    const sections = parts.filter((section) => section.text.length > 0);
    return shell.exitCode !== undefined && shell.exitCode !== 0
      ? { sections, exitCode: shell.exitCode }
      : { sections };
  }
  if (looksLikeJson(text)) {
    return { sections: [{ text: reindentJson(text.trim()), tone: "normal" }] };
  }
  return { sections: text.length > 0 ? [{ text, tone: "normal" }] : [] };
}

/**
 * Keeps the first `maxLines` lines across the sections, dropping the rest. `folded` says whether
 * anything was dropped, so the client knows to offer the full output.
 */
export function foldToolOutput(
  sections: ToolOutputSection[],
  maxLines: number,
): { sections: ToolOutputSection[]; folded: boolean } {
  const total = sections.reduce((count, section) => count + section.text.split("\n").length, 0);
  if (total <= maxLines) return { sections, folded: false };
  let budget = maxLines;
  const kept: ToolOutputSection[] = [];
  for (const section of sections) {
    if (budget <= 0) break;
    const lines = section.text.split("\n");
    kept.push({ ...section, text: lines.slice(0, budget).join("\n") });
    budget -= lines.length;
  }
  return { sections: kept, folded: true };
}

type ShellEnvelope = { stdout: string; stderr: string; exitCode?: number };

/** A `{ stdout, stderr?, code? }` object and nothing else, as the shell tool returns. */
function parseShellEnvelope(text: string): ShellEnvelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.stdout !== "string") return undefined;
  if (Object.keys(value).some((key) => !SHELL_KEYS.has(key))) return undefined;
  if (value.stderr !== undefined && typeof value.stderr !== "string") return undefined;
  const code = value.code ?? value.exitCode;
  if (code !== undefined && typeof code !== "number") return undefined;
  return {
    stdout: value.stdout,
    stderr: typeof value.stderr === "string" ? value.stderr : "",
    exitCode: code,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutFinalNewline(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** Valid JSON, or a JSON object or array cut off by the server (ending in `…`). */
function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return false;
  if (isValidJson(trimmed)) return true;
  return trimmed.endsWith("…") && /^[[{]\s*(?:["[{\]}\d-]|true|false|null)/.test(trimmed);
}

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-indents JSON with two spaces per level. A single pass that tracks string state, so braces,
 * brackets, commas and colons inside strings (escaped quotes included) are left alone, and a
 * value cut off mid-way is indented up to where it stops.
 */
export function reindentJson(source: string): string {
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  const breakLine = () => `\n${"  ".repeat(depth)}`;
  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    switch (char) {
      case '"':
        inString = true;
        out += char;
        break;
      case "{":
      case "[": {
        const close = char === "{" ? "}" : "]";
        const next = skipWhitespace(source, index + 1);
        if (source[next] === close) {
          out += char + close;
          index = next;
          break;
        }
        depth += 1;
        out += char + breakLine();
        break;
      }
      case "}":
      case "]":
        depth = Math.max(0, depth - 1);
        out += breakLine() + char;
        break;
      case ",":
        out += `,${breakLine()}`;
        break;
      case ":":
        out += ": ";
        break;
      default:
        if (!/\s/.test(char)) out += char;
    }
  }
  return out.trimEnd();
}

function skipWhitespace(source: string, from: number): number {
  let index = from;
  while (index < source.length && /\s/.test(source[index] ?? "")) index++;
  return index;
}
