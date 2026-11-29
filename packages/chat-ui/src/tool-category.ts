/**
 * What a step or a tool does, as one generic category for its icon. Keyword rules over words a
 * tool name or a humanized step label carries, so a new tool still lands in the right group, and
 * nothing here names a vendor.
 */
export const STEP_CATEGORIES = [
  "terminal",
  "code",
  "files",
  "search",
  "git",
  "skill",
  "docs",
  "web",
  "computer",
  "ticket",
  "schedule",
  "calendar",
  "memory",
  "bot",
  "chat",
  "mail",
  "drive",
  "approval",
  "database",
  "media",
  "agent",
  "integration",
  "tool",
] as const;

export type StepCategory = (typeof STEP_CATEGORIES)[number];

/**
 * Word rules for a tool's name, in priority order: the first group a name's words reach wins, so
 * `drive_search` is drive (not search) and `message_bot` is bot (not chat).
 */
const WORD_RULES: readonly (readonly [StepCategory, readonly string[]])[] = [
  ["integration", ["mcp", "integration", "integrations", "connector", "connectors"]],
  ["bot", ["bot", "bots"]],
  [
    "approval",
    ["approval", "approvals", "approve", "approved", "permission", "consent", "confirm", "ask"],
  ],
  ["memory", ["memory", "memories", "remember", "recall"]],
  [
    "schedule",
    ["schedule", "schedules", "routine", "routines", "cron", "reminder", "reminders", "timer"],
  ],
  ["calendar", ["calendar", "calendars", "event", "events", "meeting", "meetings", "availability"]],
  ["ticket", ["ticket", "tickets", "task", "tasks", "card", "cards", "board", "issue", "issues"]],
  [
    "drive",
    [
      "drive",
      "storage",
      "upload",
      "uploads",
      "download",
      "downloads",
      "bucket",
      "artifact",
      "artifacts",
    ],
  ],
  ["database", ["database", "databases", "db", "sql", "table", "tables", "row", "rows", "schema"]],
  [
    "media",
    [
      "image",
      "images",
      "photo",
      "photos",
      "video",
      "videos",
      "audio",
      "media",
      "picture",
      "pictures",
    ],
  ],
  [
    "agent",
    [
      "agent",
      "agents",
      "subagent",
      "subagents",
      "delegate",
      "delegation",
      "worker",
      "workers",
      "spawn",
    ],
  ],
  ["code", ["code"]],
  [
    "terminal",
    ["shell", "bash", "terminal", "exec", "execute", "command", "commands", "process", "sh", "run"],
  ],
  [
    "git",
    [
      "git",
      "commit",
      "commits",
      "branch",
      "branches",
      "diff",
      "merge",
      "tag",
      "release",
      "repo",
      "repository",
    ],
  ],
  ["skill", ["skill", "skills"]],
  [
    "docs",
    [
      "doc",
      "docs",
      "document",
      "documents",
      "page",
      "pages",
      "note",
      "notes",
      "markdown",
      "draft",
      "template",
      "templates",
    ],
  ],
  ["web", ["web", "url", "urls", "http", "https", "browser", "fetch", "navigate", "scrape"]],
  ["computer", ["computer", "screen", "screenshot", "desktop", "observe", "click", "keyboard"]],
  ["mail", ["email", "emails", "mail", "mails", "inbox"]],
  [
    "chat",
    [
      "message",
      "messages",
      "chat",
      "chats",
      "reply",
      "replies",
      "thread",
      "threads",
      "channel",
      "channels",
      "post",
      "dm",
    ],
  ],
  ["search", ["search", "find", "grep", "glob", "lookup", "query", "queries", "collect"]],
  [
    "files",
    [
      "file",
      "files",
      "read",
      "write",
      "edit",
      "patch",
      "path",
      "paths",
      "directory",
      "directories",
      "folder",
      "folders",
    ],
  ],
];

/** The lowercase words in a name: camelCase, snake_case, dotted and `__` names all split. */
export function toolNameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

/** A single identifier-like token (`ticket_get`, `mcp__x__y`, `Shell`), not a sentence. */
export function isToolName(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9]*(?:[_.:-]+[A-Za-z0-9]+)*$/.test(value.trim());
}

/** The category of a tool name, or `tool` when no group's words appear in it. */
export function toolCategory(name: string): StepCategory {
  const words = new Set(toolNameWords(name));
  for (const [category, keywords] of WORD_RULES) {
    if (keywords.some((keyword) => words.has(keyword))) return category;
  }
  return "tool";
}

/**
 * A step's category from its humanized label and detail. Tool-shaped labels read as tool names
 * first; then the step's own wording and detail (a URL, a command); then the words alone.
 */
export function stepCategory(label: string, detail?: string): StepCategory {
  if (isToolName(label)) {
    const byName = toolCategory(label);
    if (byName !== "tool") return byName;
  }
  const normalized = label.trim().toLowerCase().replace(/\s+/g, " ");
  const normalizedDetail = detail?.trim().toLowerCase() ?? "";

  if (
    /\b(browser|web fetch|fetch|open url|navigate)\b/.test(normalized) ||
    /^https?:\/\//.test(normalizedDetail)
  ) {
    if (!/\b(read|write|edit|list|shell|bash|terminal)\b/.test(normalized)) {
      return /\bcomputer\b/.test(normalized) ? "computer" : "web";
    }
  }
  if (/\b(computer|screen|desktop|screenshot|observe)\b/.test(normalized)) {
    return "computer";
  }
  if (/\bskill\b/.test(normalized)) {
    return "skill";
  }
  if (/\b(draft|drafted|notes|note|doc|document|markdown|page|summary)\b/.test(normalized)) {
    return "docs";
  }
  if (/\bcode mode\b/.test(normalized)) {
    return "code";
  }
  if (
    /\b(shell|bash|terminal|run command|execute|build|built|compile|test|command save|command delete)\b/.test(
      normalized,
    ) ||
    /^(npm|pnpm|yarn|bun|node|python|pytest|cargo|gh|git)\b/.test(normalizedDetail)
  ) {
    if (/\b(commit|commits|release|branch|pull request|diff|repo|tag)\b/.test(normalized)) {
      return "git";
    }
    return "terminal";
  }
  if (
    /\b(commit|commits|branch|diff|merge|pull request|release|repository|repo|git|tag)\b/.test(
      normalized,
    )
  ) {
    return "git";
  }
  if (
    /\b(read file|write file|edit|apply patch|list files|attach file|open path|save page|file|files)\b/.test(
      normalized,
    )
  ) {
    return "files";
  }
  if (/\b(search|find|grep|glob|query|lookup|issues|collect|collected)\b/.test(normalized)) {
    return "search";
  }
  if (/\b(email|mail|inbox)\b/.test(normalized)) {
    return "mail";
  }
  if (/\b(message|chat|reply|thread|channel|post|tweet)\b/.test(normalized)) {
    return "chat";
  }
  return toolCategory(normalized);
}

/** The SF Symbol (`ios`) and Ionicons glyph (`android`) a category draws as on a phone. */
export const STEP_CATEGORY_SYMBOLS: Record<StepCategory, { ios: string; android: string }> = {
  terminal: { ios: "terminal", android: "terminal-outline" },
  code: { ios: "chevron.left.forwardslash.chevron.right", android: "code-slash-outline" },
  files: { ios: "doc.text", android: "document-text-outline" },
  search: { ios: "magnifyingglass", android: "search-outline" },
  git: { ios: "arrow.triangle.branch", android: "git-branch-outline" },
  skill: { ios: "scroll", android: "book-outline" },
  docs: { ios: "square.and.pencil", android: "create-outline" },
  web: { ios: "globe", android: "globe-outline" },
  computer: { ios: "desktopcomputer", android: "desktop-outline" },
  ticket: { ios: "ticket", android: "ticket-outline" },
  schedule: { ios: "clock", android: "time-outline" },
  calendar: { ios: "calendar", android: "calendar-outline" },
  memory: { ios: "brain", android: "bulb-outline" },
  bot: { ios: "cpu", android: "hardware-chip-outline" },
  chat: { ios: "bubble.left", android: "chatbubble-outline" },
  mail: { ios: "envelope", android: "mail-outline" },
  drive: { ios: "folder", android: "folder-outline" },
  approval: { ios: "checkmark.shield", android: "shield-checkmark-outline" },
  database: { ios: "cylinder", android: "server-outline" },
  media: { ios: "photo", android: "image-outline" },
  agent: { ios: "point.3.connected.trianglepath.dotted", android: "git-network-outline" },
  integration: { ios: "puzzlepiece.extension", android: "extension-puzzle-outline" },
  tool: { ios: "wrench", android: "construct-outline" },
};

/** Calls a tool made, by its name. */
export type ToolUse = { name: string; count: number };

/** Calls that fell into one category, with the tool names they came from. */
export type CategoryUse = { category: StepCategory; count: number; names: string[] };

/** The categories tool uses fell into, most-used first; a tie keeps the order of first use. */
export function categoryUses(tools: readonly ToolUse[]): CategoryUse[] {
  const grouped = groupByCategory(
    tools.map((tool) => ({
      category: toolCategory(tool.name),
      name: tool.name,
      count: tool.count,
    })),
  );
  return grouped.sort((left, right) => right.count - left.count);
}

/**
 * The categories a run used, in order of first use, for its collapsed summary. A code-mode step
 * runs a script whose calls the receipt counts for the whole turn, so its tools are counted once,
 * where the first code step sits; a step without a receipt counts as one call of its category.
 */
export function runCategoryUses(
  steps: readonly { label: string; detail?: string }[],
  receiptTools: readonly ToolUse[],
): CategoryUse[] {
  const entries: { category: StepCategory; name: string; count: number }[] = [];
  let receiptCounted = receiptTools.length === 0;
  for (const step of steps) {
    const category = stepCategory(step.label, step.detail);
    if (category === "code" && !receiptCounted) {
      receiptCounted = true;
      for (const tool of receiptTools) {
        entries.push({ category: toolCategory(tool.name), name: tool.name, count: tool.count });
      }
    } else if (category !== "code" || receiptTools.length === 0) {
      entries.push({ category, name: step.label, count: 1 });
    }
  }
  return groupByCategory(entries);
}

function groupByCategory(
  entries: readonly { category: StepCategory; name: string; count: number }[],
): CategoryUse[] {
  const uses = new Map<StepCategory, CategoryUse>();
  for (const entry of entries) {
    const use = uses.get(entry.category) ?? { category: entry.category, count: 0, names: [] };
    use.count += entry.count;
    if (!use.names.includes(entry.name)) use.names.push(entry.name);
    uses.set(entry.category, use);
  }
  return [...uses.values()];
}

/**
 * The icon category of one step. A code-mode step is named by the saved command it ran (its detail,
 * such as `cmd.ticket_sweep`); when that names no category it stays a neutral code step. The
 * receipt's aggregate describes the whole turn, so it never stands in for a single step.
 */
export function stepIconCategory(label: string, detail?: string): StepCategory {
  const category = stepCategory(label, detail);
  if (category !== "code") return category;
  const named = detail ? toolCategory(detail) : "tool";
  return named === "tool" ? "code" : named;
}
