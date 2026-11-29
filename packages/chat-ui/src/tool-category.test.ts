import { describe, expect, it } from "vitest";
import {
  categoryUses,
  isToolName,
  runCategoryUses,
  STEP_CATEGORIES,
  STEP_CATEGORY_SYMBOLS,
  stepCategory,
  stepIconCategory,
  toolCategory,
  toolNameWords,
} from "./tool-category";

describe("toolNameWords", () => {
  it("splits snake_case, camelCase, dotted and double-underscore names", () => {
    expect(toolNameWords("ticket_get")).toEqual(["ticket", "get"]);
    expect(toolNameWords("ticketGet")).toEqual(["ticket", "get"]);
    expect(toolNameWords("mcp__server__drive_search")).toEqual([
      "mcp",
      "server",
      "drive",
      "search",
    ]);
    expect(toolNameWords("cmd.weekly_report")).toEqual(["cmd", "weekly", "report"]);
    expect(toolNameWords("message-bot")).toEqual(["message", "bot"]);
  });
});

describe("isToolName", () => {
  it("accepts one identifier, not a sentence", () => {
    expect(isToolName("ticket_get")).toBe(true);
    expect(isToolName("mcp__x__y")).toBe(true);
    expect(isToolName("Shell")).toBe(true);
    expect(isToolName("Created ticket")).toBe(false);
    expect(isToolName("3 files")).toBe(false);
  });
});

describe("toolCategory on real tool names", () => {
  const table: [string, string][] = [
    ["ticket_get", "ticket"],
    ["ticket_comment", "ticket"],
    ["ticket_create", "ticket"],
    ["ticket_update", "ticket"],
    ["schedule_list", "schedule"],
    ["routine_run", "schedule"],
    ["memory_save", "memory"],
    ["recall_memory", "memory"],
    ["message_bot", "bot"],
    ["ask_bot", "bot"],
    ["drive_search", "drive"],
    ["drive_upload", "drive"],
    ["approval_request", "approval"],
    ["ask_user", "approval"],
    ["calendar_events", "calendar"],
    ["db_query", "database"],
    ["sql_run", "database"],
    ["image_generate", "media"],
    ["subagent_spawn", "agent"],
    ["mcp__crm__lookup_account", "integration"],
    ["search_history", "search"],
    ["write_file", "files"],
    ["read_file", "files"],
    ["shell", "terminal"],
    ["run_command", "terminal"],
    ["web_fetch", "web"],
    ["browser_open", "web"],
    ["screenshot", "computer"],
    ["skill_read", "skill"],
    ["doc_create", "docs"],
    ["git_commit", "git"],
    ["email_send", "mail"],
    ["thread_post", "chat"],
    ["code", "code"],
    ["frobnicate", "tool"],
  ];
  it.each(table)("%s is %s", (name, category) => {
    expect(toolCategory(name)).toBe(category);
  });
});

describe("stepCategory", () => {
  it("keeps the humanized step labels' categories", () => {
    expect(stepCategory("Shell", "pnpm build")).toBe("terminal");
    expect(stepCategory("Code mode", "cmd.weekly_report")).toBe("code");
    expect(stepCategory("Command save", "cmd.weekly_report")).toBe("terminal");
    expect(stepCategory("Skill read", "pr-watch")).toBe("skill");
    expect(stepCategory("Compared commits", "v3.1...main")).toBe("git");
    expect(stepCategory("Drafted the release notes", "Releases / v3.2")).toBe("docs");
    expect(stepCategory("Collected 14 issues")).toBe("search");
    expect(stepCategory("Web fetch", "https://example.com")).toBe("web");
  });

  it("reads a tool-shaped step as its tool", () => {
    expect(stepCategory("ticket_get")).toBe("ticket");
    expect(stepCategory("schedule_list")).toBe("schedule");
  });

  it("reads new wording from the words alone", () => {
    expect(stepCategory("Created ticket")).toBe("ticket");
    expect(stepCategory("Saved memory")).toBe("memory");
    expect(stepCategory("Messaged bot")).toBe("bot");
  });

  it("gives every category a distinct phone symbol", () => {
    const symbols = STEP_CATEGORIES.map((category) => STEP_CATEGORY_SYMBOLS[category].android);
    expect(new Set(symbols).size).toBe(STEP_CATEGORIES.length);
  });
});

describe("categoryUses", () => {
  it("sums calls per category, most-used first, keeping the tool names", () => {
    expect(
      categoryUses([
        { name: "ticket_get", count: 3 },
        { name: "shell", count: 2 },
        { name: "ticket_comment", count: 1 },
      ]),
    ).toEqual([
      { category: "ticket", count: 4, names: ["ticket_get", "ticket_comment"] },
      { category: "terminal", count: 2, names: ["shell"] },
    ]);
  });
});

describe("runCategoryUses", () => {
  it("counts a code-mode script's receipt once, where the first code step sits", () => {
    const uses = runCategoryUses(
      [
        { label: "Code mode", detail: "cmd.a" },
        { label: "Skill read", detail: "pr-watch" },
        { label: "Code mode", detail: "cmd.b" },
      ],
      [
        { name: "ticket_get", count: 4 },
        { name: "memory_save", count: 2 },
      ],
    );
    expect(uses.map((use) => [use.category, use.count])).toEqual([
      ["ticket", 4],
      ["memory", 2],
      ["skill", 1],
    ]);
  });

  it("counts each step as one call when the run has no receipt", () => {
    expect(
      runCategoryUses([{ label: "Code mode" }, { label: "Code mode" }, { label: "Shell" }], []).map(
        (use) => [use.category, use.count],
      ),
    ).toEqual([
      ["code", 2],
      ["terminal", 1],
    ]);
  });
});

describe("stepIconCategory", () => {
  it("names a code-mode step by the saved command it ran", () => {
    expect(stepIconCategory("Code mode", "cmd.ticket_sweep")).toBe("ticket");
    expect(stepIconCategory("Code mode", "cmd.notify_bots")).toBe("bot");
  });

  it("keeps a code-mode step neutral when its command names no category", () => {
    expect(stepIconCategory("Code mode", "cmd.weekly_triage")).toBe("code");
    expect(stepIconCategory("Code mode")).toBe("code");
  });

  it("leaves other steps as their own category", () => {
    expect(stepIconCategory("Shell", "pnpm build")).toBe("terminal");
  });
});
