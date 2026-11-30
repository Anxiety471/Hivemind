import { randomUUID } from "node:crypto";
import type { AdapterContext, MemoryStore } from "@rakazo/adapter-kit";
import { MemoryRevisionConflictError } from "@rakazo/adapter-kit";
import type { McpToolOutcome, MemoryProviderResolver } from "@rakazo/adapters";
import { sharedMemorySaveError } from "@rakazo/adapters";
import { isDeletableMemoryDocument } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import * as z from "zod";
import type { AuthenticatedApiKey } from "./api-keys.js";
import { MEMORY_WRITE_TOOLS, memoryToolsFor } from "./memory-mcp.tool-definition.js";

/** Matches the note count a bot's own recall returns. */
const RECALL_LIMIT = 8;
const NOTE_PATH_MAX_LENGTH = 200;

export interface MemoryMcpDeps {
  prisma: PrismaClient;
  /** The store bots read and write through, so a note saved here is the note a bot sees. */
  memory: MemoryStore;
  /** The Space's connected memory provider, the same one bot runs recall through. */
  providers: Pick<MemoryProviderResolver, "resolve">;
}

const ListBotNotesInput = z.object({ botId: z.string().min(1).optional() });
const RecallInput = z.object({
  query: z.string().trim().min(1).max(500),
  botId: z.string().min(1).optional(),
});
const SaveSharedNoteInput = z.object({
  path: z.string().trim().min(1).max(NOTE_PATH_MAX_LENGTH),
  content: z.string(),
  expectedRevision: z.number().int().positive().optional(),
});
const ForgetSharedNoteInput = z.object({
  path: z.string().trim().min(1).max(NOTE_PATH_MAX_LENGTH),
});

function ok(value: unknown): McpToolOutcome {
  return { text: JSON.stringify(value, null, 2) };
}

function refused(text: string): McpToolOutcome {
  return { text, isError: true };
}

/**
 * Runs one tool for an authenticated key. Scope is checked here as well as by the tool list, so
 * a write call from a read-only key is refused even if a client sends it anyway.
 */
export async function callMemoryTool(
  deps: MemoryMcpDeps,
  auth: AuthenticatedApiKey,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolOutcome> {
  if (!memoryToolsFor(auth.scope).some((tool) => tool.name === name)) {
    if (MEMORY_WRITE_TOOLS.some((tool) => tool.name === name)) {
      return refused(
        "This key is read-only. Create a key with read and write access to change memory.",
      );
    }
    return refused(`Unknown tool: ${name}`);
  }
  const context: AdapterContext = {
    operationId: randomUUID(),
    traceId: randomUUID(),
    spaceId: auth.actor.spaceId,
    userId: auth.actor.userId,
    signal: new AbortController().signal,
  };
  try {
    switch (name) {
      case "list_shared_notes":
        return await listSharedNotes(deps, context);
      case "list_bot_notes":
        return await listBotNotes(deps, context, args);
      case "recall_memory":
        return await recallMemory(deps, context, args);
      case "save_shared_note":
        return await saveSharedNote(deps, context, args);
      case "forget_shared_note":
        return await forgetSharedNote(deps, context, args);
      default:
        return refused(`Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof MemoryRevisionConflictError) return refused(error.message);
    if (error instanceof IsolationError) return refused("Not found.");
    throw error;
  }
}

function invalid(error: z.ZodError): McpToolOutcome {
  return refused(`Invalid arguments: ${error.issues.map((issue) => issue.message).join("; ")}`);
}

async function listSharedNotes(deps: MemoryMcpDeps, context: AdapterContext) {
  const snapshot = await deps.memory.read({ scope: "user" }, context);
  return ok({
    notes: snapshot.documents.map((doc) => ({
      path: doc.path,
      revision: doc.revision,
      updatedAt: doc.updatedAt,
      content: doc.content,
    })),
  });
}

async function listBotNotes(
  deps: MemoryMcpDeps,
  context: AdapterContext,
  args: Record<string, unknown>,
) {
  const input = ListBotNotesInput.safeParse(args);
  if (!input.success) return invalid(input.error);
  const bots = await deps.prisma.bot.findMany({
    where: { spaceId: context.spaceId, ...(input.data.botId ? { id: input.data.botId } : {}) },
    select: { id: true, name: true, archivedAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (input.data.botId && bots.length === 0) throw new IsolationError("Bot not found");
  const bodies = await Promise.all(
    bots.map(async (bot) => {
      const snapshot = await deps.memory.read({ scope: "bot", botId: bot.id }, context);
      return {
        botId: bot.id,
        botName: bot.name,
        archived: bot.archivedAt !== null,
        notes: snapshot.documents.map((doc) => ({
          path: doc.path,
          revision: doc.revision,
          updatedAt: doc.updatedAt,
          content: doc.content,
        })),
      };
    }),
  );
  return ok({ bots: bodies });
}

async function recallMemory(
  deps: MemoryMcpDeps,
  context: AdapterContext,
  args: Record<string, unknown>,
) {
  const input = RecallInput.safeParse(args);
  if (!input.success) return invalid(input.error);
  const { query, botId } = input.data;
  const notes = await deps.memory.search({ query, scope: "all" }, context);
  // Semantic recall needs a bot's namespace, so it runs only when the caller names the bot.
  let semantic: { connected: boolean; memories: Array<Record<string, unknown>> } = {
    connected: false,
    memories: [],
  };
  if (botId) {
    const bot = await deps.prisma.bot.findFirst({
      where: { id: botId, spaceId: context.spaceId },
      select: { id: true },
    });
    if (!bot) throw new IsolationError("Bot not found");
    const configured = await deps.providers.resolve(context.spaceId);
    if (configured) {
      const response = await configured.provider.recall(
        { query, scope: configured.defaultScope, botId, limit: RECALL_LIMIT },
        context,
      );
      if (!response.ok) return refused(`Semantic memory is unavailable: ${response.error}`);
      semantic = {
        connected: true,
        memories: response.value.map((memory) => ({
          memory: memory.memory,
          id: memory.id,
          updatedAt: memory.updatedAt,
        })),
      };
    }
  }
  return ok({
    notes: notes.slice(0, RECALL_LIMIT).map((note) => ({ path: note.path, snippet: note.snippet })),
    semantic,
  });
}

async function saveSharedNote(
  deps: MemoryMcpDeps,
  context: AdapterContext,
  args: Record<string, unknown>,
) {
  const input = SaveSharedNoteInput.safeParse(args);
  if (!input.success) return invalid(input.error);
  const sizeError = sharedMemorySaveError({ path: input.data.path, content: input.data.content });
  if (sizeError) return refused(sizeError);
  const saved = await deps.memory.commit(
    {
      scope: "user",
      path: input.data.path,
      content: input.data.content,
      expectedRevision: input.data.expectedRevision,
    },
    context,
  );
  return ok({ path: saved.path, revision: saved.revision });
}

async function forgetSharedNote(
  deps: MemoryMcpDeps,
  context: AdapterContext,
  args: Record<string, unknown>,
) {
  const input = ForgetSharedNoteInput.safeParse(args);
  if (!input.success) return invalid(input.error);
  const { path } = input.data;
  if (!isDeletableMemoryDocument(path))
    return refused(`${path} cannot be deleted; save new content to it instead.`);
  const [note] = (await deps.memory.read({ scope: "user", path }, context)).documents;
  if (!note) return refused("No shared note exists at that path.");
  await deps.memory.remove({ id: note.id, scope: "user", path }, context);
  return ok({ path, removed: true });
}
