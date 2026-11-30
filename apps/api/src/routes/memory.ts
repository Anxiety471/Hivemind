import { ORPCError } from "@orpc/server";
import { MemoryRevisionConflictError } from "@rakazo/adapter-kit";
import {
  buildAgentMemoryPrompt,
  isScratchpadStatus,
  listScratchpadItems,
  mapScratchpadItem,
  memoryProviderDescriptors,
  operatorInstruction,
  readAgentMemory,
  renderBaseSystemPromptPreview,
} from "@rakazo/adapters";
import type { MemoryRoamerSettings } from "@rakazo/contracts";
import {
  hasLab,
  isDeletableMemoryDocument,
  MEMORY_ROAMER_DEFAULT_INTERVAL,
  MemoryRoamerFailuresSchema,
  MemoryRoamerReportSchema,
  resolveLabs,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { findSpaceMemoryConfig, IsolationError, readJsonColumn } from "@rakazo/db";
import {
  disconnectMemoryProvider,
  persistMemoryProviderConfig,
  serializeSpaceMemoryConfig,
  updateMemoryProviderConfig,
  updateMemoryProviderDefaultScope,
} from "../integrations/memory-provider-config.js";
import { createApiKey, listApiKeys, revokeApiKey } from "../memory-keys/api-keys.js";
import type { RouterContext } from "./context.js";

function memoryRoamerDto(
  row: {
    userId: string;
    enabled: boolean;
    intervalMinutes: number;
    lastRunAt: Date | null;
    lastError: string | null;
    lastChanges: number;
    lastModel: string | null;
    lastFailures: unknown;
    lastReport: unknown;
    retryAt: Date | null;
    retryAttempt: number;
  } | null,
): MemoryRoamerSettings {
  return {
    enabled: row?.enabled ?? false,
    intervalMinutes: row?.intervalMinutes ?? MEMORY_ROAMER_DEFAULT_INTERVAL,
    lastRunAt: row?.lastRunAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
    lastChanges: row?.lastChanges ?? 0,
    lastModel: row?.lastModel ?? null,
    lastFailures: row?.lastFailures
      ? readJsonColumn(
          MemoryRoamerFailuresSchema,
          row.lastFailures,
          { table: "memory_roamer_settings", column: "lastFailures", id: row.userId },
          { fallback: [] },
        )
      : [],
    lastReport: row?.lastReport
      ? readJsonColumn(
          MemoryRoamerReportSchema,
          row.lastReport,
          { table: "memory_roamer_settings", column: "lastReport", id: row.userId },
          { fallback: [] },
        )
      : [],
    retryAt: row?.retryAt?.toISOString() ?? null,
    retryAttempt: row?.retryAttempt ?? 0,
  };
}

async function spaceSystemPromptView(deps: RouterContext["deps"], userId: string, append: string) {
  const [user, hostAppend] = await Promise.all([
    deps.prisma.user.findUnique({
      where: { id: userId },
      select: { labs: true },
    }),
    operatorInstruction(),
  ]);
  const resolved = resolveLabs(user?.labs, deps.env?.deploymentLabs ?? []);
  const codeModeEnabled = hasLab(resolved, "code");
  return {
    basePromptPreview: renderBaseSystemPromptPreview({
      ticketBoardEnabled: hasLab(resolved, "board"),
      codeModeEnabled,
      codeFirst: codeModeEnabled && hasLab(resolved, "codeFirst"),
      docModeEnabled: hasLab(resolved, "doc"),
      dataModeEnabled: hasLab(resolved, "data"),
    }),
    append,
    hasHostAppend: Boolean(hostAppend),
  };
}

export function memoryRoutes(ctx: RouterContext) {
  const { deps, repos, taughtSkills, agentSkills, authed } = ctx;
  return {
    memory: {
      list: authed.memory.list.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            spaceId: context.actor.spaceId,
            ...(input.botId ? { botId: input.botId } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
          },
        });
        return docs.map((doc) => ({
          id: doc.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: doc.path,
          content: doc.content,
          revision: doc.revision,
          updatedAt: doc.updatedAt.toISOString(),
        }));
      }),
      budget: authed.memory.budget.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        // Read through the store a run uses, so the numbers match what the bot receives.
        const documents = await readAgentMemory(deps.memory, input.botId, {
          operationId: "mem",
          traceId: "mem",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          botId: input.botId,
          signal: context.signal ?? new AbortController().signal,
        });
        return buildAgentMemoryPrompt(documents).plan;
      }),
      update: authed.memory.update.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
          },
        });
        if (!doc) throw new IsolationError();
        const updated = await deps.memory
          .commit(
            {
              scope: doc.scope as "bot" | "user",
              botId: doc.botId ?? undefined,
              path: doc.path,
              content: input.content,
              expectedRevision: input.expectedRevision,
            },
            {
              operationId: "mem",
              traceId: "mem",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              signal: new AbortController().signal,
            },
          )
          .catch((error: unknown) => {
            if (error instanceof MemoryRevisionConflictError) {
              throw new ClientError("CONFLICT", error.message);
            }
            throw error;
          });
        return {
          id: updated.id,
          scope: doc.scope as "bot" | "user",
          botId: doc.botId,
          path: updated.path,
          content: updated.content,
          revision: updated.revision,
          updatedAt: new Date().toISOString(),
        };
      }),
      remove: authed.memory.remove.handler(async ({ context, input }) => {
        const doc = await deps.prisma.memoryDocument.findFirst({
          where: {
            id: input.documentId,
            spaceId: context.actor.spaceId,
          },
        });
        if (!doc) throw new IsolationError();
        if (!isDeletableMemoryDocument(doc.path)) {
          throw new ORPCError("BAD_REQUEST", {
            message: `${doc.path} cannot be deleted; edit its content instead.`,
          });
        }
        await deps.memory.remove(
          {
            id: doc.id,
            scope: doc.scope as "bot" | "user",
            botId: doc.botId ?? undefined,
            path: doc.path,
          },
          {
            operationId: "mem",
            traceId: "mem",
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            signal: new AbortController().signal,
          },
        );
        return { ok: true as const };
      }),
      exportMarkdown: authed.memory.exportMarkdown.handler(async ({ context, input }) => {
        const docs = await deps.prisma.memoryDocument.findMany({
          where: {
            spaceId: context.actor.spaceId,
            ...(input.botId ? { botId: input.botId } : {}),
          },
        });
        return docs.map((d) => `# ${d.path}\n\n${d.content}`).join("\n\n");
      }),
      providerConfig: authed.memory.providerConfig.handler(async ({ context }) => {
        const config = await findSpaceMemoryConfig(deps.prisma, context.actor.spaceId);
        return config ? serializeSpaceMemoryConfig(config) : null;
      }),
      providers: authed.memory.providers.handler(() => memoryProviderDescriptors()),
      connectProvider: authed.memory.connectProvider.handler(async ({ context, input }) =>
        persistMemoryProviderConfig(deps, context.actor, input),
      ),
      updateProvider: authed.memory.updateProvider.handler(async ({ context, input }) =>
        updateMemoryProviderConfig(deps, context.actor, input),
      ),
      setDefaultScope: authed.memory.setDefaultScope.handler(async ({ context, input }) =>
        updateMemoryProviderDefaultScope(deps, context.actor, input.defaultMemoryScope),
      ),
      disconnectProvider: authed.memory.disconnectProvider.handler(async ({ context }) =>
        disconnectMemoryProvider(deps, context.actor),
      ),
      apiKeys: {
        list: authed.memory.apiKeys.list.handler(async ({ context }) =>
          listApiKeys(deps.prisma, context.actor),
        ),
        create: authed.memory.apiKeys.create.handler(async ({ context, input }) =>
          createApiKey(deps.prisma, context.actor, input),
        ),
        revoke: authed.memory.apiKeys.revoke.handler(async ({ context, input }) => {
          await revokeApiKey(deps.prisma, context.actor, input.keyId);
          return { ok: true as const };
        }),
      },
      roamer: authed.memory.roamer.handler(async ({ context }) => {
        const row = await deps.prisma.memoryRoamerSettings.findUnique({
          where: { userId: context.actor.userId },
        });
        return memoryRoamerDto(row);
      }),
      setRoamer: authed.memory.setRoamer.handler(async ({ context, input }) => {
        const intervalMinutes = input.intervalMinutes ?? MEMORY_ROAMER_DEFAULT_INTERVAL;
        const row = await deps.prisma.memoryRoamerSettings.upsert({
          where: { userId: context.actor.userId },
          create: {
            userId: context.actor.userId,
            enabled: input.enabled,
            intervalMinutes,
          },
          update: {
            enabled: input.enabled,
            intervalMinutes,
          },
        });
        return memoryRoamerDto(row);
      }),
      systemPrompt: authed.memory.systemPrompt.handler(async ({ context }) => {
        const space = await deps.prisma.space.findUnique({
          where: { id: context.actor.spaceId },
          select: { systemPromptAppend: true },
        });
        return spaceSystemPromptView(deps, context.actor.userId, space?.systemPromptAppend ?? "");
      }),
      setSystemPrompt: authed.memory.setSystemPrompt.handler(async ({ context, input }) => {
        const trimmed = input.append.trim();
        const updated = await deps.prisma.space.update({
          where: { id: context.actor.spaceId },
          data: { systemPromptAppend: trimmed || null },
          select: { systemPromptAppend: true },
        });
        return spaceSystemPromptView(deps, context.actor.userId, updated.systemPromptAppend ?? "");
      }),
    },
    scratchpad: {
      list: authed.scratchpad.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return listScratchpadItems(
          { prisma: deps.prisma },
          {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            status: input.status,
            includeDone: input.includeDone ?? false,
          },
        );
      }),
      create: authed.scratchpad.create.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const row = await deps.prisma.scratchpadItem.create({
          data: {
            spaceId: context.actor.spaceId,
            botId: input.botId,
            userId: context.actor.userId,
            title: input.title.trim(),
            status: input.status,
            notes: input.notes.trim(),
          },
        });
        return mapScratchpadItem(row);
      }),
      update: authed.scratchpad.update.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            spaceId: context.actor.spaceId,
          },
        });
        if (!existing) throw new IsolationError();
        if (input.status !== undefined && !isScratchpadStatus(input.status)) {
          throw new ORPCError("BAD_REQUEST", { message: "Invalid scratchpad status." });
        }
        const row = await deps.prisma.scratchpadItem.update({
          where: { id: existing.id },
          data: {
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.notes !== undefined ? { notes: input.notes.trim() } : {}),
          },
        });
        return mapScratchpadItem(row);
      }),
      remove: authed.scratchpad.remove.handler(async ({ context, input }) => {
        const existing = await deps.prisma.scratchpadItem.findFirst({
          where: {
            id: input.itemId,
            spaceId: context.actor.spaceId,
          },
        });
        if (!existing) throw new IsolationError();
        await deps.prisma.scratchpadItem.delete({ where: { id: existing.id } });
        return { ok: true as const };
      }),
    },
    skills: {
      list: authed.skills.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.list(context.actor, input.botId);
      }),
      get: authed.skills.get.handler(async ({ context, input }) =>
        taughtSkills.get(context.actor, input.skillId),
      ),
      start: authed.skills.start.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return taughtSkills.start(context.actor, input.botId, input.goal);
      }),
      appendEvent: authed.skills.appendEvent.handler(async ({ context, input }) =>
        taughtSkills.appendEvent(context.actor, input.skillId, input.event),
      ),
      snapshot: authed.skills.snapshot.handler(async ({ context, input }) =>
        taughtSkills.snapshot(context.actor, input.skillId),
      ),
      stop: authed.skills.stop.handler(async ({ context, input }) =>
        taughtSkills.stop(context.actor, input.skillId),
      ),
      updateDraft: authed.skills.updateDraft.handler(async ({ context, input }) =>
        taughtSkills.updateDraft(context.actor, input.skillId, {
          name: input.name,
          playbook: input.playbook,
        }),
      ),
      save: authed.skills.save.handler(async ({ context, input }) =>
        taughtSkills.save(context.actor, input.skillId, input.name),
      ),
      testRun: authed.skills.testRun.handler(async ({ context, input }) =>
        taughtSkills.testRun(context.actor, input.skillId, input.prompt),
      ),
      remove: authed.skills.remove.handler(async ({ context, input }) =>
        taughtSkills.remove(context.actor, input.skillId),
      ),
    },
    agentSkills: {
      list: authed.agentSkills.list.handler(async ({ context }) => agentSkills.list(context.actor)),
      get: authed.agentSkills.get.handler(async ({ context, input }) =>
        agentSkills.get(context.actor, input),
      ),
      create: authed.agentSkills.create.handler(async ({ context, input }) =>
        agentSkills.create(context.actor, input),
      ),
      update: authed.agentSkills.update.handler(async ({ context, input }) =>
        agentSkills.update(context.actor, input),
      ),
      remove: authed.agentSkills.remove.handler(async ({ context, input }) =>
        agentSkills.remove(context.actor, input.skillId),
      ),
    },
  };
}
