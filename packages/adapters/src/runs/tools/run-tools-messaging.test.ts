import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";

const mocks = vi.hoisted(() => ({
  savedDecisionApiKey: vi.fn(
    async (..._args: unknown[]): Promise<string | undefined> => "saved-member-key",
  ),
  messageBot: vi.fn(async (..._args: unknown[]) => ({
    ok: true as const,
    botId: "bot-servo",
    name: "Servo",
    note: "Sent",
  })),
  declineBotMessage: vi.fn(async (..._args: unknown[]) => ({
    ok: true as const,
    botId: "bot-waker",
    name: "Waker",
    owner: undefined,
  })),
  handoffToGroupBot: vi.fn(async (..._args: unknown[]) => ({ ok: true as const })),
  findPostableGroup: vi.fn(
    async (..._args: unknown[]): Promise<{ error: string } | { id: string; name: string }> => ({
      id: "group-launch",
      name: "Launch",
    }),
  ),
  postToGroup: vi.fn(async (..._args: unknown[]) => ({
    ok: true as const,
    group: "Launch",
    messageId: "message-1",
    note: "Posted in Launch. It started no member.",
  })),
  readWorkspaceFile: vi.fn(async (..._args: unknown[]) => ({
    bytes: new Uint8Array([1]),
  })) as ReturnType<typeof vi.fn>,
  saveWorkspaceFile: vi.fn(async (..._args: unknown[]) => ({
    artifactId: "artifact-zip",
    block: {
      kind: "file" as const,
      artifactId: "artifact-zip",
      name: "site.zip",
      mimeType: "application/zip",
      size: 19_000,
    },
  })),
}));
vi.mock("../../messaging/bot-messages.js", () => ({
  messageBot: mocks.messageBot,
  declineBotMessage: mocks.declineBotMessage,
}));
vi.mock("../../approvals/decision-key.js", () => ({
  savedDecisionApiKey: mocks.savedDecisionApiKey,
}));
vi.mock("../../models/model-roles.js", () => ({
  effectiveModelRole: async () => ({ primary: null }),
}));
vi.mock("../../bots/group-handoff.js", () => ({ handoffToGroupBot: mocks.handoffToGroupBot }));
vi.mock("../../bots/group-post.js", () => ({
  findPostableGroup: mocks.findPostableGroup,
  postToGroup: mocks.postToGroup,
}));
vi.mock("./run-tools-files.js", () => ({
  readWorkspaceFile: mocks.readWorkspaceFile,
  saveWorkspaceFile: mocks.saveWorkspaceFile,
}));

const { messagingTools } = await import("./run-tools-messaging.js");

function callWith(name: string, args: Record<string, unknown>) {
  return {
    name,
    args: { bot_id: "bot-servo", message: "deploy this", intent: "request", ...args },
    executionId: "exec-1",
    effectKey: "effect-1",
    finish: async (result: unknown) => result,
  } as unknown as ToolCall;
}

function gatedContext(check: unknown) {
  const { ctx } = context("computer-team");
  const record = ctx as unknown as Record<string, unknown>;
  const deps = record.deps as Record<string, unknown>;
  deps.botMessageGate = { check };
  deps.prisma = {
    bot: {
      findMany: vi.fn(async (..._args: unknown[]) => [
        {
          id: "bot-coder",
          name: "Coder",
          description: "Writes code",
          computerId: "computer-team",
          computerSwitching: false,
        },
        {
          id: "bot-servo",
          name: "Servo",
          description: "Deploys",
          computerId: "computer-team",
          computerSwitching: false,
        },
      ]),
    },
  };
  record.task = { prompt: "Ship the build" };
  record.bot = {
    id: "bot-coder",
    name: "Coder",
    description: "Coordinates",
    computerId: "computer-team",
    computerSwitching: false,
  };
  return ctx;
}

function context(servoComputerId: string) {
  // A Team Computer has one shared workspace, so a bot's files sit at the root under their own path.
  const listFiles = vi.fn(async (_computer: unknown, path: string) =>
    path === "" ? [{ path: "site", kind: "directory" }] : [],
  );
  const findMany = vi.fn(async (..._args: unknown[]) => [
    { id: "bot-coder", name: "Coder", computerId: "computer-team", computerSwitching: false },
    { id: "bot-servo", name: "Servo", computerId: servoComputerId, computerSwitching: false },
  ]);
  const ctx = {
    deps: { prisma: { bot: { findMany } }, sandbox: { listFiles } },
    run: { id: "run-1", spaceId: "space-1", userId: "user-1", threadId: "thread-1" },
    bot: { id: "bot-coder", name: "Coder", computerId: "computer-team", computerSwitching: false },
    thread: { id: "thread-1", groupId: "group-1" },
    computer: { mode: "team", get: vi.fn(async () => ({ id: "computer-team" })) },
    context: {},
    secrets: [],
    state: {},
  } as unknown as RunContext;
  return { ctx, listFiles, findMany };
}

describe("declining a bot's message", () => {
  beforeEach(() => vi.clearAllMocks());

  it("records the decline on the run so no later tool call runs", async () => {
    const { ctx } = context("computer-servo");
    const result = await messagingTools.decline_bot_message!(
      ctx,
      callWith("decline_bot_message", {
        reason: "deploys are not mine",
        owner_bot_id: "bot-servo",
      }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(mocks.declineBotMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "run-1" }),
      { id: "bot-coder", name: "Coder" },
      { reason: "deploys are not mine", owner_bot_id: "bot-servo", deliveryKey: "effect-1" },
    );
    expect(ctx.state.botMessageDeclined).toBe(true);
  });

  it("leaves the run free to continue when the decline is refused", async () => {
    mocks.declineBotMessage.mockResolvedValueOnce({
      ok: false as const,
      error: "reason is required: one short line",
    } as never);
    const { ctx } = context("computer-servo");
    await expect(
      messagingTools.decline_bot_message!(ctx, callWith("decline_bot_message", { reason: " " })),
    ).resolves.toEqual({
      error: "reason is required: one short line",
    });
    expect(ctx.state.botMessageDeclined).toBeUndefined();
  });
});

describe("message_bot intent and addressing", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([undefined, "", "ask", "REQUEST"])(
    "refuses a missing or invalid intent %j before anything is sent",
    async (intent) => {
      const { ctx, findMany } = context("computer-team");
      await expect(
        messagingTools.message_bot!(ctx, callWith("message_bot", { intent, files: ["site"] })),
      ).resolves.toEqual({
        error:
          "intent is required (request, result, question, status, or fyi); use fyi for heads-ups that need no action",
      });
      expect(findMany).not.toHaveBeenCalled();
      expect(mocks.messageBot).not.toHaveBeenCalled();
    },
  );

  it.each(["request", "result", "question", "status", "fyi"] as const)(
    "passes intent %s through to delivery",
    async (intent) => {
      const { ctx } = context("computer-team");
      await messagingTools.message_bot!(ctx, callWith("message_bot", { intent }));
      expect(mocks.messageBot).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ intent }),
      );
    },
  );

  it("refuses a bot_id and confirm_name that name different bots when files are sent", async () => {
    const { ctx } = context("computer-team");
    await expect(
      messagingTools.message_bot!(
        ctx,
        callWith("message_bot", { bot_id: "bot-servo", confirm_name: "Coder", files: ["site"] }),
      ),
    ).resolves.toEqual({
      error: "bot_id and confirm_name do not match the same bot. Nothing was sent.",
    });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });
});

describe("sending files to another bot", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses more files than one message can carry before reading any", async () => {
    const { ctx, listFiles } = context("computer-team");
    await expect(
      messagingTools.message_bot!(
        ctx,
        callWith("message_bot", { files: ["a", "b", "c", "d", "e"] }),
      ),
    ).resolves.toEqual({ error: "send at most 4 files; zip the rest into one file" });
    expect(listFiles).not.toHaveBeenCalled();
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("refuses a files value that is not a list of paths", async () => {
    const { ctx } = context("computer-team");
    for (const files of ["site.zip", [""], [3]]) {
      await expect(
        messagingTools.message_bot!(ctx, callWith("message_bot", { files })),
      ).resolves.toEqual({ error: "files must be a list of file paths" });
    }
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("passes paths on a shared computer instead of copying them", async () => {
    const { ctx } = context("computer-team");
    await messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site"] }));
    expect(mocks.readWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.saveWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        message: "deploy this\n\nFiles on our shared computer:\n- site",
        files: [],
      }),
    );
  });

  it("hands off shared paths to a member of the group", async () => {
    const { ctx, findMany } = context("computer-team");
    await messagingTools.handoff_to_bot!(ctx, callWith("handoff_to_bot", { files: ["site"] }));
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ groupMembers: { some: { groupId: "group-1" } } }),
      }),
    );
    expect(mocks.handoffToGroupBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "group-1",
      expect.objectContaining({
        message: "deploy this\n\nFiles on our shared computer:\n- site",
        files: [],
      }),
    );
  });

  it("refuses a shared path that does not exist", async () => {
    const { ctx } = context("computer-team");
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["missing"] })),
    ).resolves.toEqual({ error: "missing: not found. Nothing was sent." });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("copies files for a bot with its own computer", async () => {
    const { ctx, listFiles } = context("computer-servo");
    await messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site.zip"] }));
    expect(listFiles).not.toHaveBeenCalled();
    // Filed under Servo's chat, where the copy is shown.
    expect(mocks.saveWorkspaceFile).toHaveBeenCalledWith(
      ctx,
      expect.anything(),
      "site.zip",
      expect.any(Uint8Array),
      { botId: "bot-servo" },
    );
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        message: "deploy this",
        files: [expect.objectContaining({ artifactId: "artifact-zip" })],
      }),
    );
  });

  it("asks for a zip when a copy cannot be made of a folder", async () => {
    const { ctx } = context("computer-servo");
    mocks.readWorkspaceFile.mockResolvedValueOnce({ error: "file not found or unreadable" });
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site"] })),
    ).resolves.toEqual({
      error: "site: file not found or unreadable; zip it and send the zip. Nothing was sent.",
    });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("saves nothing when any file cannot be read", async () => {
    const { ctx } = context("computer-servo");
    mocks.readWorkspaceFile
      .mockResolvedValueOnce({ bytes: new Uint8Array([1]) })
      .mockResolvedValueOnce({ error: "unsupported attachment type" });
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site.zip", "app.ts"] })),
    ).resolves.toEqual({
      error: "app.ts: unsupported attachment type; zip it and send the zip. Nothing was sent.",
    });
    expect(mocks.saveWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("reads nothing for a recipient it cannot find", async () => {
    const { ctx } = context("computer-servo");
    await expect(
      messagingTools.message_bot!(
        ctx,
        callWith("message_bot", { bot_id: "bot-gone", files: ["site.zip"] }),
      ),
    ).resolves.toEqual({
      error: expect.stringMatching(
        /^no bot found with that id or name\. Use a bot_id .*Nothing was sent\.$/,
      ),
    });
    expect(mocks.readWorkspaceFile).not.toHaveBeenCalled();
  });

  it("files a handoff's copies under the group that shows them", async () => {
    const { ctx } = context("computer-servo");
    (ctx.thread as { groupId: string | null }).groupId = null;
    await messagingTools.handoff_to_bot!(
      ctx,
      callWith("handoff_to_bot", { group_id: "group-2", files: ["site.zip"] }),
    );
    expect(mocks.saveWorkspaceFile).toHaveBeenCalledWith(
      ctx,
      expect.anything(),
      "site.zip",
      expect.any(Uint8Array),
      { botId: "bot-coder", groupId: "group-2" },
    );
  });

  it("delivers to the bot the files were prepared for, by id", async () => {
    const { ctx } = context("computer-team");
    await messagingTools.message_bot!(
      ctx,
      callWith("message_bot", { bot_id: undefined, confirm_name: "servo", files: ["site"] }),
    );
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ bot_id: "bot-servo", confirm_name: undefined }),
    );
  });

  it("refuses to share a path that holds a secret", async () => {
    const { ctx, listFiles } = context("computer-team");
    listFiles.mockResolvedValueOnce([{ path: "sk-live-1234567890", kind: "directory" }]);
    (ctx as { secrets: string[] }).secrets = ["sk-live-1234567890"];
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["sk-live-1234567890"] })),
    ).resolves.toEqual({
      error: "one of the paths can't be shared. Nothing was sent.",
    });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("sends an empty file list as a plain message without touching the computer", async () => {
    const { ctx, findMany } = context("computer-team");
    await messagingTools.message_bot!(ctx, callWith("message_bot", { files: [] }));
    expect(findMany).not.toHaveBeenCalled();
    expect(ctx.computer.get).not.toHaveBeenCalled();
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ message: "deploy this", files: [] }),
    );
  });

  it("reports an unreachable computer instead of failing the call", async () => {
    const { ctx } = context("computer-team");
    vi.mocked(ctx.computer.get).mockRejectedValueOnce(new Error("boot failed"));
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site"] })),
    ).resolves.toEqual({ error: "could not reach your computer. Nothing was sent." });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("refuses a blank message even when shared paths would fill it", async () => {
    const { ctx, listFiles } = context("computer-team");
    for (const tool of ["message_bot", "handoff_to_bot"] as const) {
      await expect(
        messagingTools[tool]!(ctx, callWith(tool, { message: "  ", files: ["site"] })),
      ).resolves.toEqual({ error: "message is required" });
    }
    expect(listFiles).not.toHaveBeenCalled();
    expect(mocks.messageBot).not.toHaveBeenCalled();
    expect(mocks.handoffToGroupBot).not.toHaveBeenCalled();
  });

  it("refuses an oversized message before copying any file", async () => {
    const { ctx } = context("computer-servo");
    for (const tool of ["message_bot", "handoff_to_bot"] as const) {
      await expect(
        messagingTools[tool]!(
          ctx,
          callWith(tool, { message: "x".repeat(8_001), files: ["site.zip"] }),
        ),
      ).resolves.toEqual({
        error:
          "message exceeds the 8000 character limit. Nothing was sent. Save long content to a file and send it with files instead of splitting it across messages.",
      });
    }
    expect(mocks.readWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.saveWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.messageBot).not.toHaveBeenCalled();
    expect(mocks.handoffToGroupBot).not.toHaveBeenCalled();
  });

  it("refuses a message the shared file list would push over the limit", async () => {
    const { ctx } = context("computer-team");
    const list = "\n\nFiles on our shared computer:\n- site";
    const room = 8_000 - list.length;
    await expect(
      messagingTools.message_bot!(
        ctx,
        callWith("message_bot", { message: "x".repeat(room + 1), files: ["site"] }),
      ),
    ).resolves.toEqual({
      error: `with the file list added, the message must stay under ${room} characters. Nothing was sent.`,
    });
    await messagingTools.message_bot!(
      ctx,
      callWith("message_bot", { message: "x".repeat(room), files: ["site"] }),
    );
    expect(mocks.messageBot).toHaveBeenCalledTimes(1);
  });

  it("names an unreadable computer as well as a wrong path when listing fails", async () => {
    const { ctx, listFiles } = context("computer-team");
    listFiles.mockRejectedValueOnce(new Error("timed out"));
    await expect(
      messagingTools.message_bot!(ctx, callWith("message_bot", { files: ["site"] })),
    ).resolves.toEqual({
      error: "site: not found, or your computer could not be read. Nothing was sent.",
    });
  });
});

describe("posting into a group from outside it", () => {
  beforeEach(() => vi.clearAllMocks());

  it("posts with copies filed under the group, keyed by the call's effect", async () => {
    const { ctx } = context("computer-team");
    await expect(
      messagingTools.post_to_group!(
        ctx,
        callWith("post_to_group", { group_name: "Launch", files: ["site.zip"] }),
      ),
    ).resolves.toMatchObject({ ok: true, group: "Launch", messageId: "message-1" });
    expect(mocks.saveWorkspaceFile).toHaveBeenCalledWith(
      ctx,
      expect.anything(),
      "site.zip",
      expect.any(Uint8Array),
      { botId: "bot-coder", groupId: "group-launch" },
    );
    expect(mocks.postToGroup).toHaveBeenCalledWith(
      ctx.deps,
      ctx.run,
      { id: "group-launch", name: "Launch" },
      expect.objectContaining({
        message: "deploy this",
        deliveryKey: "effect-1",
        files: [expect.objectContaining({ artifactId: "artifact-zip" })],
      }),
    );
  });

  it("refuses a file whose path holds a secret", async () => {
    const { ctx } = context("computer-team");
    (ctx as { secrets: string[] }).secrets = ["tok-123456"];
    await expect(
      messagingTools.post_to_group!(
        ctx,
        callWith("post_to_group", { group_name: "Launch", files: ["tok-123456.txt"] }),
      ),
    ).resolves.toEqual({ error: "one of the paths can't be shared. Nothing was posted." });
    expect(mocks.readWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.postToGroup).not.toHaveBeenCalled();
  });

  it("posts nothing to a group it can't post in", async () => {
    const { ctx } = context("computer-team");
    mocks.findPostableGroup.mockResolvedValueOnce({ error: "you are not a member of that group" });
    await expect(
      messagingTools.post_to_group!(
        ctx,
        callWith("post_to_group", { group_name: "Other", files: ["site.zip"] }),
      ),
    ).resolves.toEqual({ error: "you are not a member of that group. Nothing was posted." });
    expect(mocks.readWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.postToGroup).not.toHaveBeenCalled();
  });
});

describe("bot message gate on message_bot and handoff_to_bot", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses an off-role message before anything is sent, naming the teammate that fits", async () => {
    const check = vi.fn(async () => ({
      refused: true as const,
      confidence: 0.9,
      teammate: "Engineer",
    }));
    const ctx = gatedContext(check);
    const result = await messagingTools.message_bot!(
      ctx,
      callWith("message_bot", { message: "record this" }),
    );
    expect(result).toEqual({
      error:
        "Servo does not cover this subject; Engineer does. Message Engineer instead. Nothing was sent.",
    });
    expect(mocks.messageBot).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        sender: expect.objectContaining({ id: "bot-coder", description: "Coordinates" }),
        recipient: expect.objectContaining({ id: "bot-servo", description: "Deploys" }),
        message: "record this",
        senderTask: "Ship the build",
        images: [],
      }),
      expect.anything(),
    );
  });

  it("refuses without a named teammate when none fits", async () => {
    const check = vi.fn(async () => ({ refused: true as const, confidence: 0.9 }));
    const result = await messagingTools.message_bot!(
      gatedContext(check),
      callWith("message_bot", { message: "record this" }),
    );
    expect(result).toEqual({
      error:
        "Servo does not cover this subject. Message the teammate whose description covers it, or report back to the user. Nothing was sent.",
    });
    expect(mocks.messageBot).not.toHaveBeenCalled();
  });

  it("delivers an on-role message and records the verdict on the sent block", async () => {
    const check = vi.fn(async () => ({
      refused: false as const,
      gate: { verdict: "on_role" as const, confidence: 0.95 },
    }));
    await messagingTools.message_bot!(
      gatedContext(check),
      callWith("message_bot", { message: "review this" }),
    );
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ gate: { verdict: "on_role", confidence: 0.95 } }),
    );
  });

  it("sends PNG attachments to the checker as images", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    mocks.readWorkspaceFile.mockResolvedValueOnce({ bytes: png });
    const check = vi.fn(async () => ({
      refused: false as const,
      gate: { verdict: "unchecked" as const },
    }));
    await messagingTools.message_bot!(
      gatedContext(check),
      callWith("message_bot", { message: "see the screenshot", files: ["shot.png"] }),
    );
    expect(mocks.readWorkspaceFile).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "shot.png",
    );
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({ images: [png] }),
      expect.anything(),
    );
  });

  it("refuses a group handoff to an off-role member", async () => {
    const check = vi.fn(async () => ({ refused: true as const, confidence: 0.8 }));
    const result = await messagingTools.handoff_to_bot!(
      gatedContext(check),
      callWith("handoff_to_bot", { message: "record this" }),
    );
    expect(result).toHaveProperty("error");
    expect(mocks.handoffToGroupBot).not.toHaveBeenCalled();
  });

  it("checks with the member's saved TypeSafe key", async () => {
    const check = vi.fn(async () => ({
      refused: false as const,
      gate: { verdict: "on_role" as const },
    }));
    await messagingTools.message_bot!(
      gatedContext(check),
      callWith("message_bot", { message: "review this" }),
    );
    expect(mocks.savedDecisionApiKey).toHaveBeenCalledWith(
      expect.anything(),
      { userId: "user-1", spaceId: "space-1" },
      "typesafe",
    );
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        checker: { provider: "typesafe", model: "jev-1.14.0", apiKey: "saved-member-key" },
      }),
      expect.anything(),
    );
  });

  it("delivers unchecked when no key is saved or configured", async () => {
    mocks.savedDecisionApiKey.mockResolvedValueOnce(undefined);
    const check = vi.fn();
    await messagingTools.message_bot!(
      gatedContext(check),
      callWith("message_bot", { message: "hi" }),
    );
    expect(check).not.toHaveBeenCalled();
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.not.objectContaining({ gate: expect.anything() }),
    );
  });

  it("delivers without a checker, as before", async () => {
    await messagingTools.message_bot!(
      context("computer-team").ctx,
      callWith("message_bot", { message: "hi" }),
    );
    expect(mocks.messageBot).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.not.objectContaining({ gate: expect.anything() }),
    );
  });
});
