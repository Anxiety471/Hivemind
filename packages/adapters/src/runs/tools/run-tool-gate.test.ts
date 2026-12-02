import path from "node:path";
import type * as Core from "@rakazo/core";
import type * as Db from "@rakazo/db";
import { recordAuditEvent } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import { recordEffect } from "../lifecycle/run-effects.js";
import { gateToolCall } from "./run-tool-gate.js";
import { checkoutDataRoot, liveDeployRoot } from "./run-tool-prod-guard.js";
import type { ToolRequest } from "./run-tool-request.js";

const plans = vi.hoisted(() => [] as string[]);
vi.mock("@rakazo/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    planActionGate: (input: Parameters<typeof core.planActionGate>[0]) => {
      const plan = core.planActionGate(input);
      plans.push(plan);
      return plan;
    },
  };
});
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  recordAuditEvent: vi.fn(async () => {}),
}));
// Recording the effect a person answers is where an ask begins; the test stops there.
vi.mock("../lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => {
    throw new Error("asks the user");
  }),
}));
// A card is built once the run is held and checkpointed; the prod guard tests stop at the card.
vi.mock("../../approvals/approval-ask.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildApprovalAskBlock: vi.fn(() => {
    throw new Error("asks the user");
  }),
}));
vi.mock("../lifecycle/run-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  renewRunLease: vi.fn(async () => true),
}));
vi.mock("../assembly/run-context.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  persistTurnCheckpoint: vi.fn(async () => {}),
}));
vi.mock("../../secrets/run-secrets-expiry.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleRunSecretsExpiry: vi.fn(() => undefined),
}));

const loginUse = {
  kind: "login" as const,
  login: "work",
  site: "https://login.example.test",
  title: "login.example.test",
  fields: ["Password"],
  savedAt: "2026-09-01T00:00:01.000Z",
};

function gate(options: {
  declined?: boolean;
  trigger?: string;
  neverAsk?: boolean;
  rule?: "always_allow" | "deny";
  asks?: boolean;
}) {
  const args = { actions: [{ kind: "fill_secret", ref: "e1", secret: "work", field: "Password" }] };
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const request: ToolRequest = {
    name: "browser_act",
    args,
    executionId,
    connectorCall: { tool: "browser_act", args, executionId, route: undefined },
    effectRequest: args,
    resolvedTool: undefined,
    catalogRemapped: false,
    nextApprovedTool: undefined,
    approvedEffectKey: undefined,
    replayEffectToolName: "browser_act",
    fleetSummary: undefined,
    heldForApproval: false,
    purchase: undefined,
    cardUse: undefined,
    loginUse: options.asks === false ? undefined : loginUse,
  };
  const ctx = {
    deps: { prisma: {} },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: options.trigger ?? "user" },
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper" },
    thread: { id: "thread-1" },
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun: true },
    tools: { connector: new Map(), connectedPlugins: [] },
    state: {
      tainted: false,
      botMessageDeclined: options.declined,
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: async () =>
        options.rule
          ? [{ effect: options.rule, matchKind: "tool", matchValue: "browser_act" }]
          : [],
      loadAutoReviewPreference: async () => ({
        enabled: false,
        skipApprovals: Boolean(options.neverAsk),
      }),
    },
  };
  return gateToolCall(ctx as never, request, undefined).then(
    (outcome) => outcome,
    (error: Error) => error.message,
  );
}

describe("gateToolCall: a run that declined its message", () => {
  it("refuses every later tool call, so the run ends on its reply", async () => {
    expect(await gate({ declined: true })).toEqual({
      result: { error: expect.stringContaining("already declined") },
    });
    expect(plans).toEqual([]);
  });
});

describe("gateToolCall: a login that asks first", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it("asks the user every time, in Never ask and over an Always allow rule", async () => {
    for (const options of [{}, { neverAsk: true }, { rule: "always_allow" as const }]) {
      plans.length = 0;
      expect(await gate(options)).toBe("asks the user");
      expect(plans).toEqual(["ask"]);
    }
    // The same call without such a login runs in Never ask, without asking.
    plans.length = 0;
    await gate({ neverAsk: true, asks: false });
    expect(plans).toEqual(["allow"]);
  });

  it("is refused by a rule that blocks the tool, and in a webhook run, as a card is", async () => {
    expect(await gate({ rule: "deny" })).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
    expect(await gate({ trigger: "webhook" })).toEqual({
      result: { error: expect.stringContaining("a webhook run cannot ask") },
    });
    expect(recordAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ outcome: "denied", metadata: { reason: "login_unattended" } }),
    );
  });
});

describe("gateToolCall: the prod guard on shell", () => {
  const applied = { effect: { id: "eff-shell" }, duplicate: false };
  let prisma: {
    externalEffect: {
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    plans.length = 0;
    vi.clearAllMocks();
    vi.mocked(recordEffect).mockResolvedValue(applied as never);
    prisma = {
      externalEffect: {
        update: vi.fn(async () => ({})),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(async () => []),
      },
    };
  });

  afterEach(() => {
    vi.mocked(recordEffect).mockImplementation(async () => {
      throw new Error("asks the user");
    });
  });

  function shell(options: {
    command?: unknown;
    args?: Record<string, unknown>;
    trigger?: string;
    neverAsk?: boolean;
    rule?: "always_allow" | "deny" | "require_approval";
    writes?: Array<{ id: string; request: unknown }>;
    /** The runtime data directory the run was started with (deps.dataDir); unset by default. */
    dataDir?: string;
    /** The kind of the computer the shell call runs on; docker by default (no native shell). */
    computer?: "desktop" | "docker";
  }) {
    const args = options.args ?? { command: options.command };
    const executionId = JSON.stringify(["pi-tool", "main", "call-shell"]);
    const request: ToolRequest = {
      name: "shell",
      args,
      executionId,
      connectorCall: { tool: "shell", args, executionId, route: undefined },
      effectRequest: args,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      replayEffectToolName: "shell",
      fleetSummary: undefined,
      heldForApproval: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    // Only the run's write_file rows matter here; other lookups (repeat checks) find nothing.
    prisma.externalEffect.findMany.mockImplementation(async (query: { where: { kind: string } }) =>
      query.where.kind === "write_file" ? (options.writes ?? []) : [],
    );
    const ctx = {
      deps: { prisma, events: {}, jobs: {}, dataDir: options.dataDir },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        trigger: options.trigger ?? "user",
      },
      runId: "run-1",
      workerId: "worker-1",
      fence: 1,
      bot: { id: "bot-1", name: "Helper", description: "" },
      thread: { id: "thread-1" },
      attempt: { id: "attempt-1" },
      secrets: [],
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      computer: {
        checkpoint: { flush: async () => {} },
        mode: "dedicated",
        kind: options.computer ?? "docker",
        stored: { kind: options.computer ?? "docker" },
        lazy: { ready: undefined },
      },
      settleRunningHelpers: async () => {},
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
        tainted: false,
        preparing: false,
        approval: {},
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () =>
          options.rule ? [{ effect: options.rule, matchKind: "tool", matchValue: "shell" }] : [],
        loadAutoReviewPreference: async () => ({
          enabled: false,
          skipApprovals: Boolean(options.neverAsk),
        }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).then(
      (outcome) => outcome,
      (error: Error) => error.message,
    );
  }

  /** The card a run would show, read from the block built for it. */
  function askedCard() {
    return vi.mocked(buildApprovalAskBlock).mock.calls[0]?.[4];
  }

  const restart = "sudo -n systemctl restart rakazo-api --no-block";

  it("asks a person on an interactive run, with the class as the card's and the effect's reason", async () => {
    expect(await shell({ command: restart })).toBe("asks the user");
    expect(plans).toEqual(["allow"]);
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:systemctl" },
    });
    expect(askedCard()).toEqual(expect.objectContaining({ reviewReason: "prod-guard:systemctl" }));
  });

  it("asks on every interactive trigger a person answers", async () => {
    for (const trigger of ["user", "bot_message", "call_end", "follow_up"]) {
      vi.mocked(buildApprovalAskBlock).mockClear();
      expect(await shell({ command: restart, trigger })).toBe("asks the user");
    }
  });

  it("denies an unattended run, names the class, and records the reason on the effect", async () => {
    for (const trigger of ["webhook", "routine", "tickets"]) {
      prisma.externalEffect.update.mockClear();
      const outcome = await shell({ command: restart, trigger });
      expect(outcome).toEqual({
        result: { error: expect.stringContaining("prod guard (systemctl)") },
      });
      expect(outcome).toEqual({
        result: { error: expect.stringContaining("Run it from an interactive chat") },
      });
      expect(prisma.externalEffect.update).toHaveBeenCalledWith({
        where: { id: "eff-shell" },
        data: { reviewReason: "prod-guard:systemctl" },
      });
      expect(prisma.externalEffect.updateMany).toHaveBeenCalledWith({
        where: { id: "eff-shell", status: "intended" },
        data: { status: "denied" },
      });
    }
    expect(recordAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        outcome: "denied",
        metadata: { reason: "prod_guard", guardClass: "systemctl" },
      }),
    );
  });

  it("keeps the guard over an always-allow rule", async () => {
    expect(await shell({ command: restart, rule: "always_allow" })).toBe("asks the user");
    expect(await shell({ command: restart, rule: "always_allow", trigger: "webhook" })).toEqual({
      result: { error: expect.stringContaining("prod guard (systemctl)") },
    });
  });

  it("keeps a saved deny as a deny, without a card", async () => {
    expect(await shell({ command: restart, rule: "deny" })).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
    expect(recordEffect).not.toHaveBeenCalled();
  });

  it("still asks in Never ask on an interactive run, and denies in one with nobody to ask", async () => {
    expect(await shell({ command: restart, neverAsk: true })).toBe("asks the user");
    expect(plans).toEqual(["allow"]);
    expect(await shell({ command: restart, neverAsk: true, trigger: "routine" })).toEqual({
      result: { error: expect.stringContaining("prod guard (systemctl)") },
    });
  });

  it("follows a script the run wrote, one level deep", async () => {
    const writes = [
      {
        id: "write-1",
        request: { path: "build.sh", content: "#!/bin/sh\nsystemctl restart rakazo-api\n" },
      },
    ];
    expect(await shell({ command: "bash build.sh", writes })).toBe("asks the user");
    expect(prisma.externalEffect.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ runId: "run-1", kind: "write_file" }),
      }),
    );
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:systemctl" },
    });
    expect(await shell({ command: "sudo -n bash build.sh", writes, trigger: "webhook" })).toEqual({
      result: { error: expect.stringContaining("prod guard (systemctl)") },
    });
  });

  it("does not read the run's writes for a script it did not write", async () => {
    const writes = [
      { id: "write-1", request: { path: "other.sh", content: "systemctl restart x" } },
    ];
    expect(await shell({ command: "bash build.sh", writes })).toEqual({ call: expect.anything() });
    expect(prisma.externalEffect.update).not.toHaveBeenCalled();
  });

  it("passes an allowed command through untouched", async () => {
    const outcome = await shell({ command: "echo hi > /tmp/x" });
    expect(outcome).toEqual({ call: expect.anything() });
    expect(prisma.externalEffect.update).not.toHaveBeenCalled();
    expect(prisma.externalEffect.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ kind: "write_file" }) }),
    );
  });

  it("asks for the same command however the shell call names it", async () => {
    // Item 1: the handler runs args.cmd, and a non-string command is stringified the same way.
    expect(await shell({ args: { cmd: "systemctl restart x" } })).toBe("asks the user");
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:systemctl" },
    });
    expect(await shell({ args: { command: ["systemctl restart x"] } })).toBe("asks the user");
    expect(await shell({ args: { cmd: "systemctl restart x" }, trigger: "routine" })).toEqual({
      result: { error: expect.stringContaining("prod guard (systemctl)") },
    });
  });

  it("asks on a messaging run, a person messaging the bot", async () => {
    // Item 9: a messaging run is a person's message; tickets, routine and webhook stay denied.
    expect(await shell({ command: restart, trigger: "messaging" })).toBe("asks the user");
    for (const trigger of ["tickets", "routine", "webhook"]) {
      expect(await shell({ command: restart, trigger })).toEqual({
        result: { error: expect.stringContaining("prod guard (systemctl)") },
      });
    }
  });

  it("marks a guard card once-only, and leaves an ordinary ask card's flag unchanged", async () => {
    // Item 8: "Always allow" does nothing for a guard ask, so its card is once-only.
    expect(await shell({ command: restart })).toBe("asks the user");
    expect(askedCard()).toEqual(expect.objectContaining({ onceOnly: true }));
    vi.mocked(buildApprovalAskBlock).mockClear();
    // An ordinary ask (a saved require-approval rule on shell, no guard hit) keeps the flag it had.
    expect(await shell({ command: "echo hi > /tmp/x", rule: "require_approval" })).toBe(
      "asks the user",
    );
    expect(askedCard()).toEqual(expect.objectContaining({ onceOnly: false }));
  });

  it("guards writes under the checkout the server runs from", async () => {
    // Item 10: the live root is resolved at runtime, not written into the source.
    expect(liveDeployRoot().length).toBeGreaterThan(1);
    expect(await shell({ command: `cp x ${liveDeployRoot()}/a` })).toBe("asks the user");
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:protected-write" },
    });
  });

  it("lets a write into the data folder inside the checkout through", async () => {
    // A: DATA_DIR inside the checkout is data, not code; the same checkout's code is still guarded.
    expect(await shell({ command: `echo x > ${checkoutDataRoot()}/homes/bot/notes.txt` })).toEqual({
      call: expect.anything(),
    });
    expect(await shell({ command: `cp a ${liveDeployRoot()}/apps/x` })).toBe("asks the user");
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:protected-write" },
    });
  });

  it("does not guard the runtime's own data folder, absolute or relative to the working directory", async () => {
    // A (follow-up): the data folder the runtime writes to is deps.dataDir, which a dev start from a
    // subfolder of the checkout puts under that subfolder, not under the checkout's data folder.
    const runtimeData = `${liveDeployRoot()}/apps/worker/data`;
    const relativeToCwd = path.relative(process.cwd(), runtimeData);
    for (const dataDir of [runtimeData, relativeToCwd]) {
      expect(
        await shell({ command: `echo x > ${runtimeData}/homes/bot/notes.txt`, dataDir }),
      ).toEqual({ call: expect.anything() });
    }
    // The same checkout's code is still guarded when the runtime data folder is set.
    expect(await shell({ command: `cp a ${liveDeployRoot()}/apps/x`, dataDir: runtimeData })).toBe(
      "asks the user",
    );
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:protected-write" },
    });
  });

  it("guards a heredoc body fed to a shell on an unattended run", async () => {
    // B: the body is the shell's stdin, so an unattended run is refused with the class named.
    expect(
      await shell({ command: "bash <<'EOF'\nsystemctl restart x\nEOF", trigger: "webhook" }),
    ).toEqual({
      result: { error: expect.stringContaining("prod guard (systemctl)") },
    });
  });

  it("resolves a relative write against the directory a native shell starts in", async () => {
    // D: a desktop computer has a native shell, so its requested directory is the starting one.
    expect(
      await shell({
        command: "echo x > a",
        computer: "desktop",
        args: { command: "echo x > a", cwd: liveDeployRoot() },
      }),
    ).toBe("asks the user");
    expect(prisma.externalEffect.update).toHaveBeenCalledWith({
      where: { id: "eff-shell" },
      data: { reviewReason: "prod-guard:protected-write" },
    });
  });

  it("ignores the requested directory on a container computer", async () => {
    // D: a container's directory is confined under its workspace, so it is not used here.
    expect(
      await shell({
        command: "echo x > a",
        computer: "docker",
        args: { command: "echo x > a", cwd: "/etc" },
      }),
    ).toEqual({ call: expect.anything() });
    expect(prisma.externalEffect.update).not.toHaveBeenCalled();
  });
});
