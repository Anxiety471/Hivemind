import type { UsageOperationKind } from "@rakazo/adapter-kit";
import { planLimitsReader, readMemberPlanLimits, resolveBotWorkspacePath } from "@rakazo/adapters";
import type { ExportManifest } from "@rakazo/contracts";
import { attachmentMaxBytes, resolveBotAvatarSet } from "@rakazo/contracts";
import {
  AttachmentValidationError,
  ClientError,
  validTimezoneOrUtc,
  wallClock,
  zonedDateTime,
} from "@rakazo/core";
import { IsolationError, LISTED_ARTIFACT, Prisma, parseComputerMode } from "@rakazo/db";
import { requireIdentityConfirmation } from "../auth/identity-confirmation.js";
import {
  createOwnedArtifact,
  deleteArtifactFamily,
  getOwnedArtifact,
  getSpaceArtifact,
  getSpaceArtifactById,
  listArtifactVersions,
  listSpaceArtifacts,
} from "../content/artifacts.js";
import {
  createDriveFolder,
  deleteDriveFilePermanent,
  deleteDriveFolderPermanent,
  emptyDriveTrash,
  getDriveFile,
  getDriveFolderTree,
  listDriveChanges,
  listDriveFiles,
  moveDriveFile,
  moveDriveFolder,
  renameDriveFile,
  renameDriveFolder,
  restoreDriveFile,
  restoreDriveFolder,
  trashDriveFile,
  trashDriveFolder,
  updateDriveFile,
} from "../content/files/index.js";
import { querySpaceSearch } from "../content/search.js";
import { listSpaceRuns } from "../threads/runs.js";
import { loadAllMessages } from "../threads/thread-message-pages.js";
import type { RouterContext } from "./context.js";

/**
 * The figures of a group of usage_records, each summed over the calls that have it. Input is
 * uncached input plus both cache buckets, so cached input counts once. The Go usage.summary runs
 * the same columns (apps/api-go/internal/procedures/usage/usage.go); keep them in step. The cost
 * is the model-priced cost (modelCostUsd), not the provider's reported costUsd.
 */
const usageAggregateSelect = Prisma.sql`
  COUNT(*)::bigint AS "modelCalls",
  COUNT(*) FILTER (WHERE u."inputTokens" IS NULL OR u."outputTokens" IS NULL)::bigint AS "untrackedCalls",
  COUNT(*) FILTER (WHERE u."modelCostUsd" IS NULL)::bigint AS "unpricedCalls",
  SUM(u."inputTokens" + COALESCE(u."cacheReadTokens", 0) + COALESCE(u."cacheWriteTokens", 0))::bigint AS "inputTokens",
  SUM(u."outputTokens")::bigint AS "outputTokens",
  SUM(u."cacheReadTokens")::bigint AS "cacheReadTokens",
  SUM(u."cacheWriteTokens")::bigint AS "cacheWriteTokens",
  SUM(u."totalTokens")::bigint AS "totalTokens",
  SUM(u."modelCostUsd")::double precision AS "costUsd"
`;

type UsageAggregate = {
  modelCalls: bigint | number;
  untrackedCalls: bigint | number;
  unpricedCalls: bigint | number;
  inputTokens: bigint | number | null;
  outputTokens: bigint | number | null;
  cacheReadTokens: bigint | number | null;
  cacheWriteTokens: bigint | number | null;
  totalTokens: bigint | number | null;
  costUsd: number | null;
};

const toNum = (v: bigint | number | null | undefined) =>
  v == null ? 0 : typeof v === "bigint" ? Number(v) : v;

/**
 * UsageTotalsSchema's figures for one group. A group with no calls reads 0 throughout; otherwise
 * a figure is null only when no counted call has it.
 */
function usageTotals(row?: UsageAggregate) {
  const calls = toNum(row?.modelCalls);
  const tokens = (value: bigint | number | null | undefined) =>
    calls === 0 ? 0 : value == null ? null : Math.round(toNum(value));
  return {
    modelCalls: calls,
    untrackedCalls: toNum(row?.untrackedCalls),
    unpricedCalls: toNum(row?.unpricedCalls),
    inputTokens: tokens(row?.inputTokens),
    outputTokens: tokens(row?.outputTokens),
    cacheReadTokens: tokens(row?.cacheReadTokens),
    cacheWriteTokens: tokens(row?.cacheWriteTokens),
    totalTokens: tokens(row?.totalTokens),
    costUsd: calls === 0 ? 0 : (row?.costUsd ?? null),
  };
}
type UsageTotalsPoint = ReturnType<typeof usageTotals>;

/** Adds two buckets: a figure stays null only when neither bucket has it. */
function mergeUsagePoints(a: UsageTotalsPoint, b: UsageTotalsPoint): UsageTotalsPoint {
  if (a.modelCalls === 0) return b;
  if (b.modelCalls === 0) return a;
  const add = (x: number | null, y: number | null) => (x == null ? y : y == null ? x : x + y);
  return {
    modelCalls: a.modelCalls + b.modelCalls,
    untrackedCalls: a.untrackedCalls + b.untrackedCalls,
    unpricedCalls: a.unpricedCalls + b.unpricedCalls,
    inputTokens: add(a.inputTokens, b.inputTokens),
    outputTokens: add(a.outputTokens, b.outputTokens),
    cacheReadTokens: add(a.cacheReadTokens, b.cacheReadTokens),
    cacheWriteTokens: add(a.cacheWriteTokens, b.cacheWriteTokens),
    totalTokens: add(a.totalTokens, b.totalTokens),
    costUsd: add(a.costUsd, b.costUsd),
  };
}

const EXPORT_MESSAGE_PAGE_SIZE = 500;

export function contentRoutes(ctx: RouterContext) {
  const { deps, repos, favicons, groupRepos, authed, refreshExpiredCredential } = ctx;
  return {
    artifacts: {
      list: authed.artifacts.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const rows = await deps.prisma.artifact.findMany({
          where: {
            botId: input.botId,
            groupId: null,
            spaceId: context.actor.spaceId,
            trashedAt: null,
            ...LISTED_ARTIFACT,
          },
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          groupId: row.groupId,
          runId: row.runId,
          name: row.name,
          description: row.description,
          mimeType: row.mimeType,
          size: row.size,
          version: row.version,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      listSpace: authed.artifacts.listSpace.handler(async ({ context, input }) => {
        if (input.botId) await repos.getBot(context.actor, input.botId);
        return listSpaceArtifacts(deps, context.actor, input);
      }),
      listVersions: authed.artifacts.listVersions.handler(async ({ context, input }) => {
        return listArtifactVersions(deps, context.actor, input);
      }),
      create: authed.artifacts.create.handler(async ({ context, input }) => {
        const botId = input.botId
          ? (await repos.getBot(context.actor, input.botId)).id
          : (await groupRepos.getGroupTarget(context.actor, input.groupId!)).members[0]?.bot.id;
        if (!botId) throw new IsolationError();
        try {
          return await createOwnedArtifact(
            { ...deps, maxUploadSizeBytes: attachmentMaxBytes(deps.env) },
            context.actor,
            { ...input, botId },
          );
        } catch (error) {
          if (error instanceof AttachmentValidationError) {
            throw new ClientError("BAD_REQUEST", error.message);
          }
          throw error;
        }
      }),
      get: authed.artifacts.get.handler(async ({ context, input }) => {
        if (input.groupId) {
          const group = await groupRepos.getGroupTarget(context.actor, input.groupId);
          const contextBotId = group.members[0]?.bot.id;
          if (!contextBotId) throw new IsolationError();
          return getSpaceArtifact(deps, context.actor, {
            artifactId: input.artifactId,
            groupId: input.groupId,
            contextBotId,
          });
        }
        await repos.getBot(context.actor, input.botId!);
        try {
          return await getOwnedArtifact(deps, context.actor, {
            botId: input.botId!,
            artifactId: input.artifactId,
          });
        } catch (error) {
          if (error instanceof IsolationError) throw error;
          throw error;
        }
      }),
      getById: authed.artifacts.getById.handler(async ({ context, input }) => {
        return getSpaceArtifactById(deps, context.actor, input);
      }),
      remove: authed.artifacts.remove.handler(async ({ context, input }) => {
        return deleteArtifactFamily(deps, context.actor, { familyId: input.artifactId });
      }),
    },
    files: {
      list: authed.files.list.handler(async ({ context, input }) =>
        listDriveFiles(deps, context.actor, input),
      ),
      get: authed.files.get.handler(async ({ context, input }) =>
        getDriveFile(deps, context.actor, input.fileId),
      ),
      folderTree: authed.files.folderTree.handler(async ({ context }) => ({
        folders: await getDriveFolderTree(deps, context.actor),
      })),
      changes: authed.files.changes.handler(async ({ context, input }) =>
        listDriveChanges(deps, context.actor, input),
      ),
      createFolder: authed.files.createFolder.handler(async ({ context, input }) =>
        createDriveFolder(deps, context.actor, input),
      ),
      renameFolder: authed.files.renameFolder.handler(async ({ context, input }) =>
        renameDriveFolder(deps, context.actor, input),
      ),
      moveFolder: authed.files.moveFolder.handler(async ({ context, input }) =>
        moveDriveFolder(deps, context.actor, input),
      ),
      trashFolder: authed.files.trashFolder.handler(async ({ context, input }) => {
        await trashDriveFolder(deps, context.actor, input.folderId);
        return { ok: true as const };
      }),
      restoreFolder: authed.files.restoreFolder.handler(async ({ context, input }) =>
        restoreDriveFolder(deps, context.actor, input.folderId),
      ),
      deleteFolder: authed.files.deleteFolder.handler(async ({ context, input }) => {
        await deleteDriveFolderPermanent(deps, context.actor, input.folderId);
        return { ok: true as const };
      }),
      rename: authed.files.rename.handler(async ({ context, input }) =>
        renameDriveFile(deps, context.actor, input),
      ),
      update: authed.files.update.handler(async ({ context, input }) =>
        updateDriveFile(deps, context.actor, input),
      ),
      move: authed.files.move.handler(async ({ context, input }) =>
        moveDriveFile(deps, context.actor, input),
      ),
      trash: authed.files.trash.handler(async ({ context, input }) => {
        await trashDriveFile(deps, context.actor, input.fileId);
        return { ok: true as const };
      }),
      restore: authed.files.restore.handler(async ({ context, input }) =>
        restoreDriveFile(deps, context.actor, input.fileId),
      ),
      deletePermanent: authed.files.deletePermanent.handler(async ({ context, input }) => {
        await deleteDriveFilePermanent(deps, context.actor, input.fileId);
        return { ok: true as const };
      }),
      emptyTrash: authed.files.emptyTrash.handler(async ({ context }) => ({
        ok: true as const,
        deletedFiles: await emptyDriveTrash(deps, context.actor),
      })),
    },
    usage: {
      list: authed.usage.list.handler(async ({ context }) => {
        const rows = await deps.prisma.usageRecord.findMany({
          where: { spaceId: context.actor.spaceId, userId: context.actor.userId },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          runId: row.runId,
          provider: row.provider,
          model: row.model,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          cacheReadTokens: row.cacheReadTokens,
          cacheWriteTokens: row.cacheWriteTokens,
          cacheWrite1hTokens: row.cacheWrite1hTokens,
          reasoningTokens: row.reasoningTokens,
          totalTokens: row.totalTokens,
          costUsd: row.costUsd,
          costSource: row.costSource,
          pricingVersion: row.pricingVersion,
          usageSource: row.usageSource,
          callId: row.callId,
          operationId: row.operationId,
          operationKind: row.operationKind as UsageOperationKind,
          parentRunId: row.parentRunId,
          agentId: row.agentId,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      limits: authed.usage.limits.handler(({ context }) =>
        readMemberPlanLimits(
          deps.prisma,
          deps.secrets,
          context.actor.userId,
          deps.planLimits ?? planLimitsReader,
          (secretId, provider) => refreshExpiredCredential(context.actor, secretId, provider),
        ),
      ),
      summary: authed.usage.summary.handler(async ({ context }) => {
        const where = { spaceId: context.actor.spaceId, userId: context.actor.userId };
        const [totalsRows, modelRows, runGroups] = await Promise.all([
          deps.prisma.$queryRaw<UsageAggregate[]>(Prisma.sql`
            SELECT ${usageAggregateSelect}
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
          `),
          deps.prisma.$queryRaw<
            (UsageAggregate & { provider: string; model: string })[]
          >(Prisma.sql`
            SELECT u.provider, u.model, ${usageAggregateSelect}
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
            GROUP BY u.provider, u.model
          `),
          deps.prisma.usageRecord.groupBy({ by: ["runId", "parentRunId"], where }),
        ]);
        const runs = new Set(runGroups.map((row) => row.parentRunId ?? row.runId).filter(Boolean))
          .size;
        return {
          ...usageTotals(totalsRows[0]),
          runs,
          models: modelRows
            .map((row) => ({ provider: row.provider, model: row.model, ...usageTotals(row) }))
            .sort(
              (a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.modelCalls - a.modelCalls,
            ),
        };
      }),
      breakdown: authed.usage.breakdown.handler(async ({ context, input }) => {
        const where = {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        } as const;
        const now = new Date();
        const member = await deps.prisma.user.findUnique({
          where: { id: context.actor.userId },
          select: { timezone: true },
        });
        const timezone = validTimezoneOrUtc(member?.timezone ?? "UTC");
        const localDay = (at: Date) => wallClock(at, timezone).slice(0, 10);
        const days = input.range === "today" ? 1 : input.range === "7d" ? 7 : 30;
        const firstDate = new Date(`${localDay(now)}T00:00:00Z`);
        firstDate.setUTCDate(firstDate.getUTCDate() - days + 1);
        const since =
          input.range === "all"
            ? null
            : zonedDateTime(firstDate.toISOString().slice(0, 10), timezone)!;
        const rangeFilter = Prisma.sql`
          AND u."createdAt" <= ${now}::timestamp(3)
          ${since ? Prisma.sql`AND u."createdAt" >= ${since}::timestamp(3)` : Prisma.empty}
        `;
        const modelFilter =
          input.provider && input.model
            ? Prisma.sql`AND u.provider = ${input.provider} AND u.model = ${input.model}`
            : input.provider
              ? Prisma.sql`AND u.provider = ${input.provider}`
              : input.model
                ? Prisma.sql`AND u.model = ${input.model}`
                : Prisma.empty;
        const botFilter = input.botId ? Prisma.sql`AND u."botId" = ${input.botId}` : Prisma.empty;

        type BreakdownRow = UsageAggregate & { runs: bigint | number };
        type ModelRow = UsageAggregate & { provider: string; model: string };
        type TimeRow = UsageAggregate & { bucket: string };
        type BotRow = BreakdownRow & { botId: string; name: string | null; deleted: boolean };
        const runsSelect = Prisma.sql`COUNT(DISTINCT COALESCE(u."parentRunId", u."runId")) FILTER (WHERE COALESCE(u."parentRunId", u."runId") IS NOT NULL)::bigint AS runs`;

        const [totalsRows, modelRows, timeRows, botRows, modelOptionRows] =
          await deps.prisma.$transaction(
            (tx) =>
              Promise.all([
                tx.$queryRaw<BreakdownRow[]>(Prisma.sql`
            SELECT ${usageAggregateSelect}, ${runsSelect}
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
              ${rangeFilter} ${modelFilter} ${botFilter}
          `),
                tx.$queryRaw<ModelRow[]>(Prisma.sql`
            SELECT u.provider, u.model, ${usageAggregateSelect}
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
              ${rangeFilter} ${modelFilter} ${botFilter}
            GROUP BY u.provider, u.model
            ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC
          `),
                tx.$queryRaw<TimeRow[]>(Prisma.sql`
            SELECT to_char(u."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS bucket,
              ${usageAggregateSelect}
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
              ${rangeFilter} ${modelFilter} ${botFilter}
            GROUP BY bucket
            ORDER BY bucket ASC
          `),
                // The selectors list everything used in the range, so any bot/model pair stays selectable.
                tx.$queryRaw<BotRow[]>(Prisma.sql`
            SELECT u."botId" AS "botId",
              COALESCE(b.name, bd.name) AS name,
              (b.id IS NULL) AS deleted,
              ${usageAggregateSelect}, ${runsSelect}
            FROM usage_records u
            LEFT JOIN bots b ON b.id = u."botId"
            LEFT JOIN bot_deletions bd ON bd.id = u."botId"
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
              AND u."botId" IS NOT NULL
              ${rangeFilter}
            GROUP BY u."botId", b.id, b.name, bd.name
            ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC
          `),
                tx.$queryRaw<{ provider: string; model: string }[]>(Prisma.sql`
            SELECT u.provider, u.model
            FROM usage_records u
            WHERE u."spaceId" = ${where.spaceId} AND u."userId" = ${where.userId}
              ${rangeFilter}
            GROUP BY u.provider, u.model
            ORDER BY COALESCE(SUM(u."totalTokens"), 0) DESC, COUNT(*) DESC
          `),
              ]),
            { isolationLevel: "RepeatableRead" },
          );

        const nextDay = (day: string) =>
          new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const points = new Map(timeRows.map((row) => [row.bucket, usageTotals(row)] as const));
        const firstDay = since ? localDay(since) : timeRows[0]?.bucket;
        const lastDay = localDay(now);
        const overTimeUnit =
          input.range === "all" &&
          firstDay &&
          Date.parse(lastDay) - Date.parse(firstDay) > 60 * 86_400_000
            ? "month"
            : "day";
        const overTime: ({ date: string } & UsageTotalsPoint)[] = [];
        // Every day or month in the range gets a point, so quiet stretches show as gaps.
        for (
          let day = timeRows.length > 0 ? firstDay : undefined;
          day && day <= lastDay;
          day = nextDay(day)
        ) {
          const date = overTimeUnit === "month" ? `${day.slice(0, 7)}-01` : day;
          const point = points.get(day);
          const last = overTime.at(-1);
          if (last?.date !== date) {
            overTime.push({ date, ...(point ?? usageTotals()) });
          } else if (point) {
            Object.assign(last, mergeUsagePoints(last, point));
          }
        }

        return {
          range: input.range,
          totals: { ...usageTotals(totalsRows[0]), runs: toNum(totalsRows[0]?.runs) },
          modelOptions: modelOptionRows.map(({ provider, model }) => ({ provider, model })),
          models: modelRows.map((row) => ({
            provider: row.provider,
            model: row.model,
            ...usageTotals(row),
          })),
          overTimeUnit,
          overTime,
          bots: botRows.map((row) => ({
            id: row.botId,
            name: row.name,
            deleted: row.deleted,
            runs: toNum(row.runs),
            ...usageTotals(row),
          })),
        };
      }),
    },
    export: {
      bot: authed.export.bot.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread || !bot.computer) throw new IsolationError();
        const homeKey = bot.computer.homeKey;
        const computerMode = parseComputerMode(bot.computer.scope);
        const exportContext = {
          operationId: "export",
          traceId: "export",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: new AbortController().signal,
        };
        const [memory, routines, files, history] = await Promise.all([
          deps.prisma.memoryDocument.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          deps.prisma.routine.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          (async () => {
            // A Team Computer's workspace is shared by the Space's bots, so it holds no file
            // that belongs to this bot; exporting the Space's files here would give another
            // bot's work the same portable manifest. Dedicated computers stay private.
            if (computerMode === "team") return [] as ExportManifest["files"];
            const exported: ExportManifest["files"] = [];
            const directory = resolveBotWorkspacePath(computerMode, bot.id, "");
            // Root dotfiles contain computer state rather than portable bot files.
            for await (const file of deps.home.exportHome(homeKey, exportContext, {
              directory,
              skipHidden: true,
            })) {
              exported.push(exportFile(file.path, file.content));
            }
            return exported;
          })(),
          loadAllMessages(deps.prisma, bot.thread.id, EXPORT_MESSAGE_PAGE_SIZE),
        ]);
        return {
          version: 1 as const,
          exportedAt: new Date().toISOString(),
          bot: {
            name: bot.name,
            description: bot.description,
            instructions: bot.instructions,
            color: bot.color,
            avatarSet: resolveBotAvatarSet(bot.avatarSet),
          },
          memory: memory.map((m) => ({ path: m.path, content: m.content })),
          routines: routines.map((r) => ({
            name: r.name,
            prompt: r.prompt,
            crons: r.crons,
            timezone: r.timezone,
          })),
          files,
          history,
        };
      }),
      accountToken: authed.export.accountToken.handler(async ({ context }) => {
        await requireIdentityConfirmation(deps.auth, context);
        return { token: await deps.auth.issueAccountExportToken(context.actor.userId) };
      }),
    },
    search: {
      query: authed.search.query.handler(async ({ context, input }) => ({
        hits: await querySpaceSearch(deps.prisma, context.actor, input.q, context.signal),
      })),
    },
    links: {
      favicon: authed.links.favicon.handler(async ({ input }) => favicons.favicon(input.origin)),
    },
    runs: {
      list: authed.runs.list.handler(async ({ context, input }) => ({
        runs: await listSpaceRuns(deps.prisma, context.actor, input.filter, {
          includeTickets: input.includeTickets,
        }),
      })),
    },
  };
}

/** Valid UTF-8 stays readable text; anything else is base64 so the bytes survive the JSON. */
function exportFile(path: string, content: Uint8Array): ExportManifest["files"][number] {
  try {
    return {
      path,
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
    };
  } catch {
    return { path, content: Buffer.from(content).toString("base64"), encoding: "base64" };
  }
}
