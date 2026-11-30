import type { MessageBlock } from "@rakazo/contracts";
import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import {
  inferAttachmentMimeType,
  isBackgroundRunTrigger,
  messageBlockForArtifact,
} from "@rakazo/core";
import type { Artifact, Prisma } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import {
  isLegacyBotSubtreePath,
  resolveBotWorkspacePath,
} from "../../computers/screens/computer-support.js";
import { generateMediaFromTool } from "../../media/media-generation-tools.js";
import { mediaDelivery, scheduleMediaPoll } from "../../media/media-video-poll.js";
import {
  desktopGuardApplies,
  desktopProtectionGuardMessage,
} from "../../providers/computer/desktop/desktop-command-guard.js";
import { protectedActivateScriptWriteRefusal } from "../../providers/computer/desktop/desktop-guard-words.js";
import { attachWorkspaceFileToThread } from "../../storage/thread-artifacts.js";
import type { RunWorkspace } from "../../tools/workspace-file-tools.js";
import {
  listFilesFromTool,
  readFileFromTool,
  renderPlotFromTool,
} from "../../tools/workspace-file-tools.js";
import type { RunContext } from "../assembly/run-context.js";
import { persistMessageInTransaction, runLeaseFor } from "../assembly/run-messages.js";
import { textContentArg } from "../turn/tool-text.js";
import { readStoppedRunFile } from "./run-stopped-file.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { recordComputerAction } from "./run-tools-computer.js";

export type AttachmentBlock = Extract<MessageBlock, { kind: "image" | "file" }>;

function runWorkspace(ctx: RunContext, call: ToolCall): RunWorkspace {
  return {
    botId: ctx.bot.id,
    computerMode: ctx.computer.mode,
    computer: () => ctx.computer.get("tool", call.name),
    markDirty: () => ctx.computer.checkpoint.markDirty(),
    context: ctx.context,
    runSecrets: ctx.secrets,
  };
}

export async function artifactGroupId(ctx: RunContext): Promise<string | undefined> {
  const threadId = ctx.source.conversationThreadId;
  if (!threadId || threadId === ctx.thread.id) return ctx.thread.groupId ?? undefined;
  const conversation = await ctx.deps.prisma.thread.findFirst({
    where: { id: threadId, spaceId: ctx.run.spaceId },
    select: { groupId: true },
  });
  return conversation?.groupId ?? undefined;
}

/** Generate an image or video, or with recoverOnly, only resume a job an earlier attempt started. */
export async function callMediaTool(ctx: RunContext, call: ToolCall, recoverOnly = false) {
  const { deps, run, thread, context } = ctx;
  const { name, args, executionId, applied } = call;
  const mediaGeneration = ctx.providers.mediaGeneration;
  if (
    (name !== "generate_image" && name !== "generate_video") ||
    isBackgroundRunTrigger(run.trigger) ||
    !mediaGeneration ||
    !deps.artifacts
  )
    return { error: "Media generation is unavailable." };
  const result = await generateMediaFromTool({
    name,
    args,
    executionId: applied?.effect.id ?? executionId,
    recoverOnly,
    provider: mediaGeneration,
    prisma: deps.prisma,
    context,
    run,
    threadGeneration: thread.historyCompactionGeneration,
    ...mediaDelivery({ ...deps, artifacts: deps.artifacts }, run, {
      providerId: mediaGeneration.id,
      groupId: await artifactGroupId(ctx),
      operationId: executionId,
    }),
  });
  // The run may end before the video does, so a background poll posts it when it is ready.
  if (
    result &&
    "jobId" in result &&
    result.jobId &&
    "status" in result &&
    (result.status === "queued" || result.status === "running")
  )
    await scheduleMediaPoll(deps.jobs, result.jobId);
  return result;
}

async function generateMedia(ctx: RunContext, call: ToolCall) {
  return call.finish(await callMediaTool(ctx, call));
}

/** Workspace files, attachments, plots and generated media. */
export const fileTools: ToolHandlers = {
  async list_files(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    const workspace = runWorkspace(ctx, call);
    return listFilesFromTool(deps.sandbox, workspace, args);
  },
  async read_file(ctx, call) {
    const { deps } = ctx;
    const { args } = call;
    const workspace = runWorkspace(ctx, call);
    return readFileFromTool(deps.sandbox, workspace, args, (path, maxBytes) =>
      readStoppedRunFile(ctx, path, maxBytes),
    );
  },
  async write_file(ctx, call) {
    const { deps, bot, context } = ctx;
    const { name, args } = call;
    const filePath = String(args.path ?? "notes/result.txt");
    if (desktopGuardApplies(ctx.computer)) {
      const activateRefusal = protectedActivateScriptWriteRefusal(filePath);
      if (activateRefusal) {
        return call.finish({ error: desktopProtectionGuardMessage(activateRefusal, filePath) });
      }
    }
    const storedPath = resolveBotWorkspacePath(ctx.computer.mode, bot.id, filePath);
    if (ctx.computer.mode === "team" && isLegacyBotSubtreePath(storedPath)) {
      return call.finish({
        error:
          "Per-bot bots/<id>/ directories are retired on the Team Computer. Default to Space Drive (drive_save or attach_file) for deliverables and artifacts, or write shared workspace files directly under the shared root.",
        path: filePath,
      });
    }
    const content = new TextEncoder().encode(textContentArg(args.content, ""));
    ctx.computer.checkpoint.markDirty();
    try {
      await deps.sandbox.writeFile(
        await ctx.computer.get("tool", name),
        { path: storedPath, content },
        context,
      );
    } catch (error) {
      await recordComputerAction(ctx, call, "write_file", filePath, {
        error: error instanceof Error ? error.message : "could not write file",
      });
      throw error;
    }
    await recordComputerAction(ctx, call, "write_file", filePath, { bytes: content.byteLength });
    return call.finish({ ok: true, path: filePath });
  },
  generate_image: generateMedia,
  generate_video: generateMedia,
  async render_plot(ctx, call) {
    const { deps, run } = ctx;
    const { args, executionId } = call;
    const workspace = runWorkspace(ctx, call);
    return renderPlotFromTool(deps, run, args, executionId, workspace, call.finish);
  },
  async attach_file(ctx, call) {
    const { deps, run, bot } = ctx;
    // `files` attaches several in one message, in order; `path` (with name, description, slug)
    // attaches one.
    const batch = Array.isArray(call.args.files);
    const files = (batch ? (call.args.files as unknown[]) : [call.args]).map((entry) => {
      const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const text = (key: string) => (typeof item[key] === "string" ? item[key] : undefined);
      return {
        path: String(item.path ?? ""),
        meta: { name: text("name"), description: text("description"), slug: text("slug") },
      };
    });
    const fail = async (filePath: string, error: string) => {
      await recordComputerAction(ctx, call, "attach_file", filePath, { error });
      return call.finish({ error, path: filePath });
    };
    if (files.length === 0) return fail("", "no files to attach");
    // Every file is read before any is saved, so one bad path attaches nothing.
    const reads: Uint8Array[] = [];
    for (const file of files) {
      const read = await readWorkspaceFile(ctx, call, file.path);
      if ("error" in read) return fail(file.path, read.error);
      reads.push(read.bytes);
    }
    const saved: { path: string; artifactId: string }[] = [];
    try {
      // Background runs post no message (publishMessage drops attachment blocks).
      const background = isBackgroundRunTrigger(run.trigger);
      const lease = runLeaseFor(deps, run.id);
      const owner = { botId: bot.id, groupId: await artifactGroupId(ctx) };
      const blocks: MessageBlock[] = [];
      let committed: Awaited<ReturnType<typeof persistMessageInTransaction>> | undefined;
      for (const [index, file] of files.entries()) {
        const last = index === files.length - 1;
        const result = await saveWorkspaceFile(
          ctx,
          batch ? { ...call, executionId: `${call.executionId}:${index}` } : call,
          file.path,
          reads[index]!,
          owner,
          file.meta,
          // The message commits with the last artifact row, so a post that fails leaves no
          // message pointing at files that were never saved.
          background || !last
            ? undefined
            : async (tx, artifact) => {
                committed = await persistMessageInTransaction(
                  tx,
                  run,
                  "bot",
                  [...blocks, messageBlockForArtifact(artifact)],
                  run.trigger === "bot_message" ? false : undefined,
                  undefined,
                  false,
                  lease,
                );
              },
        );
        blocks.push(result.block);
        saved.push({ path: file.path, artifactId: result.artifactId });
      }
      if (committed)
        await deps.events
          .notify(run.threadId, committed.eventSeq, committed.firstResponseRunId)
          .catch((error) => getLogger().error("thread message realtime notification", error));
      await bestEffort(
        "attach_file space files change",
        Promise.resolve(deps.events.publishSpaceChange?.(run.spaceId, "files")),
      );
      for (const file of saved) await recordComputerAction(ctx, call, "attach_file", file.path);
      return call.finish(batch ? { ok: true, files: saved } : { ok: true, ...saved[0] });
    } catch (error) {
      const message = error instanceof Error ? error.message : "could not attach file";
      const failed = files[saved.length]?.path ?? "";
      return saved.length > 0
        ? fail(
            failed,
            `${message} (saved to Space Drive before the failure: ${saved.map((file) => file.path).join(", ")})`,
          )
        : fail(failed, message);
    }
  },
};

/** Read a file from this bot's computer that can become an attachment, without saving it. */
export async function readWorkspaceFile(
  ctx: RunContext,
  call: ToolCall,
  filePath: string,
): Promise<{ error: string } | { bytes: Uint8Array }> {
  const { deps, bot, context } = ctx;
  if (!deps.artifacts) return { error: "artifact storage unavailable" };
  let bytes: Uint8Array;
  try {
    bytes = await deps.sandbox.readFile(
      await ctx.computer.get("tool", call.name),
      resolveBotWorkspacePath(ctx.computer.mode, bot.id, filePath),
      context,
      { maxBytes: deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES },
    );
  } catch {
    return { error: "file not found or unreadable" };
  }
  if (!inferAttachmentMimeType(filePath)) return { error: "unsupported attachment type" };
  return { bytes };
}

/**
 * Save a file read from this bot's computer as an attachment of the chat that will show it:
 * a bot's own chat, or a group's.
 */
export async function saveWorkspaceFile(
  ctx: RunContext,
  call: ToolCall,
  filePath: string,
  bytes: Uint8Array,
  owner: { botId: string; groupId?: string },
  meta: { name?: string; description?: string; slug?: string } = {},
  onAttached?: (tx: Prisma.TransactionClient, artifact: Artifact) => Promise<void>,
): Promise<{ artifactId: string; block: AttachmentBlock }> {
  const { deps, run } = ctx;
  if (!deps.artifacts) throw new Error("artifact storage unavailable");
  return attachWorkspaceFileToThread(
    {
      prisma: deps.prisma,
      artifacts: deps.artifacts,
      maxUploadSizeBytes: deps.maxUploadSizeBytes,
      maxFileUploadSizeBytes: deps.maxFileUploadSizeBytes,
    },
    {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: owner.botId,
      groupId: owner.groupId,
      runId: run.id,
      filePath,
      bytes,
      operationId: call.executionId,
      name: meta.name,
      description: meta.description,
      slug: meta.slug,
      onAttached,
    },
  );
}
