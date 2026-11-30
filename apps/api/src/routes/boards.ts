import { ORPCError } from "@orpc/server";
import {
  commentTicket,
  createTicket,
  decideTicket,
  ticketWaitingOnBotIds,
  updateTicket,
} from "@rakazo/adapters";
import { normalizeBoardRepositories, parseTicketRef } from "@rakazo/contracts";
import { escapeSearchWildcards } from "@rakazo/core";
import type { Board as BoardRow, Prisma, PrismaClient } from "@rakazo/db";
import {
  ensureBoard,
  findTicket,
  IsolationError,
  listBoards,
  listTicketComments,
  toBoardDto,
  toTicketCommentDto,
  toTicketDto,
} from "@rakazo/db";
import type { RouterContext } from "./context.js";
import { HEARTBEAT, withHeartbeats } from "./shared.js";

async function resolveSpaceBoard(
  prisma: PrismaClient,
  spaceId: string,
  boardId?: string,
): Promise<BoardRow> {
  const board = await ensureBoard(prisma, spaceId);
  if (boardId === undefined || boardId === board.id) return board;
  const found = await prisma.board.findFirst({ where: { id: boardId, spaceId } });
  if (!found) throw new ORPCError("BAD_REQUEST", { message: "Unknown board." });
  return found;
}

export function boardsRoutes(ctx: RouterContext) {
  const { deps, repos, boardEnabled, ticketDeps } = ctx;
  return {
    boards: {
      list: boardEnabled.boards.list.handler(async ({ context }) => {
        await ensureBoard(deps.prisma, context.actor.spaceId);
        const rows = await listBoards(deps.prisma, context.actor.spaceId);
        return rows.map(toBoardDto);
      }),
      get: boardEnabled.boards.get.handler(async ({ context }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        return toBoardDto(board);
      }),
      rename: boardEnabled.boards.rename.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const nextPrefix = input.ticketPrefix?.toUpperCase();
        const changesPrefix = nextPrefix !== undefined && nextPrefix !== board.ticketPrefix;
        if (changesPrefix) {
          const tickets = await deps.prisma.ticket.count({
            where: { boardId: board.id, spaceId: context.actor.spaceId },
          });
          if (tickets > 0) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Cannot change the ticket prefix once tickets exist.",
            });
          }
        }
        // Only a changed prefix is written: replaying a case-only value could
        // restore a prefix that a concurrent rename already replaced.
        const data = {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(changesPrefix ? { ticketPrefix: nextPrefix } : {}),
          ...(input.repositories !== undefined
            ? {
                repositories: normalizeBoardRepositories(
                  input.repositories,
                ) as Prisma.InputJsonValue,
              }
            : {}),
        };
        let row: BoardRow;
        if (changesPrefix) {
          // The write itself must still require an empty board: createTicket
          // commits its first insert after this count ran, so only this check
          // stops the prefix from retroactively changing existing ticket refs.
          // nextNumber closes the lock-wait gap: createTicket's transaction
          // increments this same row, and Postgres rechecks a scalar predicate
          // against the committed row, while the tickets subquery can keep its
          // pre-wait snapshot and miss the inserted ticket.
          const [updated] = await deps.prisma.board.updateManyAndReturn({
            where: {
              id: board.id,
              spaceId: context.actor.spaceId,
              nextNumber: board.nextNumber,
              tickets: { none: {} },
            },
            data,
          });
          if (!updated) {
            throw new ORPCError("BAD_REQUEST", {
              message: "Cannot change the ticket prefix once tickets exist.",
            });
          }
          row = updated;
        } else {
          row = await deps.prisma.board.update({ where: { id: board.id }, data });
        }
        return toBoardDto(row);
      }),
      subscribe: boardEnabled.boards.subscribe.handler(async function* ({ context }) {
        const spaceId = context.actor.spaceId;
        // A quiet board still gets a frame so a half-open stream is noticed and proxies keep the
        // connection; it is marked as liveness, and clients do not read the board for it.
        const events = withHeartbeats(context, (signal) =>
          deps.boardEvents.follow(spaceId, signal),
        );
        for await (const next of events) {
          yield next === HEARTBEAT
            ? { spaceId, createdAt: new Date().toISOString(), heartbeat: true }
            : next;
        }
      }),
    },
    tickets: {
      list: boardEnabled.tickets.list.handler(async ({ context, input }) => {
        const board = await resolveSpaceBoard(deps.prisma, context.actor.spaceId, input.boardId);
        const q = input.q?.trim();
        // The database side has to match the text the user typed: a `%` or `_`
        // would otherwise widen the match, and a `\` would swallow the
        // character after it.
        const likeQ = q ? escapeSearchWildcards(q) : q;
        const filters: Prisma.TicketWhereInput[] = [];
        if (input.assigneeBotId) {
          filters.push({
            OR: [
              { assigneeBotId: input.assigneeBotId },
              { workerBotIds: { has: input.assigneeBotId } },
              { ownerBotId: input.assigneeBotId },
            ],
          });
        }
        if (input.workerBotId) {
          filters.push({
            OR: [
              { workerBotIds: { has: input.workerBotId } },
              { assigneeBotId: input.workerBotId },
            ],
          });
        }
        if (input.ownerBotId) filters.push({ ownerBotId: input.ownerBotId });
        if (input.ownerUserId) {
          filters.push({
            ownerUserId: input.ownerUserId === "me" ? context.actor.userId : input.ownerUserId,
          });
        }
        if (q) {
          filters.push({
            OR: [
              { title: { contains: likeQ, mode: "insensitive" } },
              { description: { contains: likeQ, mode: "insensitive" } },
            ],
          });
        }
        const where: Prisma.TicketWhereInput = {
          spaceId: context.actor.spaceId,
          boardId: board.id,
          ...(input.status ? { status: input.status } : {}),
          archivedAt: input.archived ? { not: null } : null,
          ...(filters.length > 0 ? { AND: filters } : {}),
        };
        const rows = await deps.prisma.ticket.findMany({
          where,
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        });
        const blockedIds = rows.filter((row) => row.status === "blocked").map((row) => row.id);
        const [bots, latestComments] =
          blockedIds.length > 0
            ? await Promise.all([
                deps.prisma.bot.findMany({
                  where: { spaceId: context.actor.spaceId, archivedAt: null },
                  select: { id: true, name: true },
                }),
                deps.prisma.ticketComment.findMany({
                  where: { spaceId: context.actor.spaceId, ticketId: { in: blockedIds } },
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  distinct: ["ticketId"],
                  select: { ticketId: true, body: true },
                }),
              ])
            : [[], []];
        const latestBody = new Map(latestComments.map((row) => [row.ticketId, row.body]));
        return {
          tickets: rows.map((row) => {
            const ticket = toTicketDto(row, board.ticketPrefix);
            const waitingOnBotIds = ticketWaitingOnBotIds(row, latestBody.get(row.id), bots);
            return waitingOnBotIds.length > 0 ? { ...ticket, waitingOnBotIds } : ticket;
          }),
        };
      }),
      get: boardEnabled.tickets.get.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const row = await findTicket(deps.prisma, context.actor.spaceId, board, input);
        if (!row) {
          if (input.ref && !parseTicketRef(input.ref, board.ticketPrefix)) {
            throw new ORPCError("BAD_REQUEST", { message: "Invalid ticket reference." });
          }
          throw new IsolationError();
        }
        return toTicketDto(row, board.ticketPrefix);
      }),
      create: boardEnabled.tickets.create.handler(async ({ context, input }) => {
        await resolveSpaceBoard(deps.prisma, context.actor.spaceId, input.boardId);
        const botIds = new Set<string>();
        if (input.ownerBotId) botIds.add(input.ownerBotId);
        if (input.assigneeBotId) botIds.add(input.assigneeBotId);
        for (const id of input.workerBotIds ?? []) botIds.add(id);
        for (const botId of botIds) await repos.getBot(context.actor, botId);
        const result = await createTicket(ticketDeps, {
          ...input,
          ...(input.ownerUserId === "me" ? { ownerUserId: context.actor.userId } : {}),
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.ticket;
      }),
      update: boardEnabled.tickets.update.handler(async ({ context, input }) => {
        const botIds = new Set<string>();
        if (input.ownerBotId) botIds.add(input.ownerBotId);
        if (input.assigneeBotId) botIds.add(input.assigneeBotId);
        for (const id of input.workerBotIds ?? []) botIds.add(id);
        for (const botId of botIds) await repos.getBot(context.actor, botId);
        const result = await updateTicket(ticketDeps, {
          ...input,
          ...(input.ownerUserId === "me" ? { ownerUserId: context.actor.userId } : {}),
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.ticket;
      }),
      move: boardEnabled.tickets.move.handler(async ({ context, input }) => {
        const result = await updateTicket(ticketDeps, {
          ...input,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.ticket;
      }),
      comment: boardEnabled.tickets.comment.handler(async ({ context, input }) => {
        const result = await commentTicket(ticketDeps, {
          id: input.ticketId,
          body: input.body,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result.comment;
      }),
      decide: boardEnabled.tickets.decide.handler(async ({ context, input }) => {
        const result = await decideTicket(ticketDeps, {
          ticketId: input.ticketId,
          optionId: input.optionId,
          customAnswer: input.customAnswer,
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
        });
        if ("error" in result) throw new ORPCError("BAD_REQUEST", { message: result.error });
        return result;
      }),
      triageNeedsYou: boardEnabled.tickets.triageNeedsYou.handler(async ({ context, input }) => {
        if (input.spaceId !== context.actor.spaceId) throw new ORPCError("FORBIDDEN");
        return deps.needsYou.triageNeedsYou(context.actor.spaceId);
      }),
      comments: boardEnabled.tickets.comments.handler(async ({ context, input }) => {
        const board = await ensureBoard(deps.prisma, context.actor.spaceId);
        const ticket = await deps.prisma.ticket.findFirst({
          where: { id: input.ticketId, spaceId: context.actor.spaceId, boardId: board.id },
        });
        if (!ticket) throw new IsolationError();
        const rows = await listTicketComments(deps.prisma, context.actor.spaceId, ticket.id);
        return rows.map(toTicketCommentDto);
      }),
    },
  };
}
