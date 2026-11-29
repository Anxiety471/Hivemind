/**
 * A code-mode error as a reader sees it: the sentences a person needs first, with the call
 * signature the error states folded behind them, and a stack trace kept as code. Conservative:
 * an error that matches none of these shapes stays one plain message.
 */
export type ToolErrorView = {
  /** The human sentences: the error without its leading `Error: ` name. */
  message: string;
  /** The call the error expected, one entry per line, when it states one. */
  signature?: string[];
  /** The line that points to the description tool, shown with the signature. */
  hint?: string;
  /** A stack trace's lines after its first, shown as code. */
  trace?: string[];
};

/** The leading `Error: ` a receipt's error carries; the card's own Failed status says the rest. */
const ERROR_NAME_PREFIX = /^Error: /;

export function formatToolError(raw: string): ToolErrorView {
  const text = raw.replace(ERROR_NAME_PREFIX, "").trim();
  const lines = text.split("\n");
  if (lines.length >= 2 && lines.some((line) => /^\s+at\s+\S/.test(line))) {
    return { message: (lines[0] ?? "").trim(), trace: lines.slice(1) };
  }
  const at = text.search(/(?:^|\s)Expected: codemode\.\w+\(/);
  if (at < 0) return { message: text };
  const message = text.slice(0, at).trim();
  if (!message) return { message: text };
  const rest = text.slice(text.indexOf("codemode.", at)).trim();
  // Found by a plain search and an anchored test, so a long run of whitespace costs one pass.
  const hintStart = rest.indexOf("Call codemode.");
  const hintFits = hintStart >= 0 && /^Call codemode\.\w+\(/.test(rest.slice(hintStart));
  const signature = (hintFits ? rest.slice(0, hintStart) : rest).trim();
  if (!endsAsCallSignature(signature)) return { message: text };
  const hint = hintFits ? rest.slice(hintStart).trim() : undefined;
  return {
    message,
    signature: wrapSignature(signature),
    ...(hint ? { hint } : {}),
  };
}

/** A call ends in `)`, optionally followed by `=> ` and the result type. */
function endsAsCallSignature(signature: string): boolean {
  const arrow = signature.lastIndexOf("=>");
  const head = arrow < 0 ? signature : signature.slice(0, arrow);
  if (!head.trimEnd().endsWith(")")) return false;
  return arrow < 0 || signature.slice(arrow + 2).trim() !== "";
}

/**
 * A call signature in lines: each `;` or `,` inside its braces ends a line, and the lines under the
 * first are indented, so the parameters read one per line.
 */
export function wrapSignature(signature: string): string[] {
  const lines: string[] = [];
  let line = "";
  let braces = 0;
  let nested = 0;
  let previous = "";
  for (const char of signature) {
    line += char;
    if (char === "{") braces += 1;
    if (char === "}") braces = Math.max(0, braces - 1);
    // Generics and parentheses keep their commas; `=>` is an arrow, not a closing angle.
    if (char === "<" || char === "(") nested += 1;
    if ((char === ">" && previous !== "=") || char === ")") nested = Math.max(0, nested - 1);
    previous = char;
    const breaks = char === ";" || (char === "," && nested === 0);
    if (breaks && braces > 0) {
      lines.push(line.trim());
      line = "";
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines.map((text, index) => (index === 0 ? text : `  ${text}`));
}
