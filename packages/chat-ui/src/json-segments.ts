/**
 * JSON values found inside running tool output: a value on its own line, after a `label: `, or
 * several back to back on one line (`console.log(a, b)` joins its arguments with spaces). The text
 * between them stays prose, and a value the output cut short is read as far as it goes.
 */

/** Nesting deeper than this is not read as JSON; it bounds the work on hostile input. */
const MAX_NESTING = 32;
/** A value longer than this is not read: tool output is capped well below it. */
const MAX_VALUE_CHARS = 20_000;
/** Values read from one text; the rest of the text stays prose. */
const MAX_VALUES = 60;
/** Unfinished openers tried as a cut-short value; each try runs to the end of the text. */
const MAX_PARTIAL_READS = 2;

export type JsonSegment =
  | { kind: "text"; text: string }
  | { kind: "json"; value: unknown; partial: boolean };

/**
 * The text as prose and JSON values in order, or undefined when it holds no value. A value is an
 * object with a key, or an array with an object or array in it (or two strings), so braces in
 * passing prose and short bracketed words stay text.
 */
export function jsonSegments(text: string): JsonSegment[] | undefined {
  const { closeAt, nesting } = matchBrackets(text);
  const segments: JsonSegment[] = [];
  let prose = 0;
  let values = 0;
  let partialReads = 0;
  const pushProse = (end: number) => {
    const body = text.slice(prose, end).trim();
    if (body) segments.push({ kind: "text", text: body });
  };
  let i = 0;
  while (i < text.length && values < MAX_VALUES) {
    const char = text[i];
    if (char !== "{" && char !== "[") {
      i++;
      continue;
    }
    const end = closeAt[i] ?? -1;
    let value: unknown;
    let next = i + 1;
    let partial = false;
    if (end >= 0) {
      if (end - i < MAX_VALUE_CHARS && (nesting[i] ?? 0) < MAX_NESTING) {
        value = parseWhole(text.slice(i, end + 1));
        if (readable(value, false)) next = end + 1;
        else value = undefined;
      }
    } else if (partialReads < MAX_PARTIAL_READS && text.length - i <= MAX_VALUE_CHARS) {
      partialReads++;
      value = parsePartial(text.slice(i));
      if (readable(value, true)) {
        partial = true;
        next = text.length;
      } else value = undefined;
    }
    if (value === undefined) {
      i++;
      continue;
    }
    pushProse(i);
    segments.push({ kind: "json", value, partial });
    values++;
    prose = next;
    i = next;
    if (partial) break;
  }
  if (values === 0) return undefined;
  pushProse(text.length);
  return segments;
}

/** A tool's own cut-off marker at the end of a value, `, …]` or `…}`, which is not JSON: taken off. */
export function stripCutMarker(line: string): string {
  const last = line.at(-1);
  if (last !== "]" && last !== "}") return line;
  const head = line.slice(0, -1).trimEnd();
  if (!head.endsWith("…")) return line;
  return `${head.slice(0, -1).trimEnd().replace(/,$/, "")}${last}`;
}

/**
 * Each opener's matching closer and its nesting depth, from one pass. A quote ends at its line's
 * end, since JSON never spans lines, so a stray quote in prose costs one line at most.
 */
function matchBrackets(text: string): { closeAt: Int32Array; nesting: Uint8Array } {
  const closeAt = new Int32Array(text.length).fill(-1);
  const nesting = new Uint8Array(text.length);
  const stack: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"' || char === "\n") inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") {
      nesting[i] = Math.min(stack.length, 255);
      stack.push(i);
    } else if (char === "}" || char === "]") {
      const open = stack.at(-1);
      if (open !== undefined && text[open] === (char === "}" ? "{" : "[")) {
        stack.pop();
        closeAt[open] = i;
      }
    }
  }
  return { closeAt, nesting };
}

function parseWhole(source: string): unknown {
  const value = parseContainer(source);
  return value ?? parseContainer(stripCutMarker(source));
}

function parseContainer(source: string): unknown {
  try {
    const value: unknown = JSON.parse(source);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

function isContainer(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

function readable(value: unknown, partial: boolean): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    if (partial) return true;
    return (
      value.some(isContainer) ||
      (value.length >= 2 && value.every((item) => typeof item === "string"))
    );
  }
  return Object.keys(value as object).length > 0;
}

type Frame = { close: "}" | "]"; object: boolean; afterColon: boolean };

/**
 * A JSON container the output cut short, read as far as it goes: an unfinished string keeps its
 * text, an unfinished key or number is dropped, and the open containers are closed. A trailing
 * ellipsis the tool wrote is taken off first. Linear: every character is read once.
 */
function parsePartial(raw: string): unknown {
  let source = raw.trimEnd();
  if (source.endsWith("…")) source = source.slice(0, -1).trimEnd();
  const stack: Frame[] = [];
  const closers = () =>
    stack
      .map((frame) => frame.close)
      .reverse()
      .join("");
  // The last point where the text cut there, closed, is a complete value.
  let safeEnd = -1;
  let safeCloser = "";
  const markSafe = (end: number) => {
    safeEnd = end;
    safeCloser = closers();
  };
  let inString = false;
  let stringIsValue = false;
  let escapeStart = -1;
  let hexLeft = 0;
  let tokenStart = -1;
  const endToken = (end: number) => {
    if (tokenStart >= 0) markSafe(end);
    tokenStart = -1;
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inString) {
      if (escapeStart >= 0) {
        if (hexLeft > 0) {
          hexLeft -= 1;
          if (hexLeft === 0) escapeStart = -1;
        } else if (i === escapeStart + 1) {
          if (char === "u") hexLeft = 4;
          else escapeStart = -1;
        }
        continue;
      }
      if (char === "\\") escapeStart = i;
      else if (char === '"') {
        inString = false;
        if (stringIsValue) markSafe(i + 1);
      }
      continue;
    }
    if (char === " " || char === "\n" || char === "\t" || char === "\r") {
      endToken(i);
    } else if (char === "{" || char === "[") {
      endToken(i);
      if (stack.length >= MAX_NESTING) return undefined;
      stack.push({ close: char === "{" ? "}" : "]", object: char === "{", afterColon: false });
    } else if (char === "}" || char === "]") {
      endToken(i);
      const frame = stack.pop();
      if (frame?.close !== char) return undefined;
      markSafe(i + 1);
    } else if (char === ",") {
      endToken(i);
      const frame = stack.at(-1);
      if (!frame) return undefined;
      markSafe(i);
      frame.afterColon = false;
    } else if (char === ":") {
      endToken(i);
      const frame = stack.at(-1);
      if (frame) frame.afterColon = true;
    } else if (char === '"') {
      endToken(i);
      const frame = stack.at(-1);
      stringIsValue = !frame?.object || frame.afterColon;
      inString = true;
    } else if (tokenStart < 0) {
      tokenStart = i;
    }
  }
  const candidates: string[] = [];
  if (inString) {
    // A string cut inside an escape loses the escape; a key cut short is dropped, not kept.
    if (stringIsValue) {
      const body = escapeStart >= 0 ? source.slice(0, escapeStart) : source;
      candidates.push(`${body}"${closers()}`);
    }
  } else {
    candidates.push(`${source}${closers()}`);
  }
  if (safeEnd >= 0) candidates.push(`${source.slice(0, safeEnd)}${safeCloser}`);
  for (const candidate of candidates) {
    const value = parseContainer(candidate);
    if (value !== undefined) return value;
  }
  return undefined;
}
