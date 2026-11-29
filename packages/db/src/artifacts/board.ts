import type {
  Board,
  BoardRepository,
  Ticket,
  TicketAttentionTriage,
  TicketComment,
  TicketDecision,
  TicketIssue,
  TicketPriority,
  TicketPullRequest,
  TicketStatus,
} from "@rakazo/contracts";
import {
  BoardRepositorySchema,
  parseTicketRef,
  TICKET_ARCHIVE_AFTER_DAYS,
  TicketAttentionTriageSchema,
  TicketDecisionSchema,
  TicketIssueSchema,
  TicketPrioritySchema,
  TicketPullRequestSchema,
  TicketStatusSchema,
  ticketRef,
} from "@rakazo/contracts";
import type {
  Board as BoardRow,
  Prisma,
  PrismaClient,
  TicketComment as TicketCommentRow,
  Ticket as TicketRow,
} from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";

/** skipDuplicates tolerates concurrent first opens without aborting their transactions. */
export async function ensureBoard(prisma: PrismaClient, spaceId: string): Promise<BoardRow> {
  const existing = await prisma.board.findUnique({ where: { spaceId } });
  if (existing) return existing;
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: { name: true },
  });
  const name = space?.name.trim() || "Board";
  await prisma.board.createMany({ data: [{ spaceId, name }], skipDuplicates: true });
  return prisma.board.findUniqueOrThrow({ where: { spaceId } });
}

export async function listBoards(prisma: PrismaClient, spaceId: string): Promise<BoardRow[]> {
  return prisma.board.findMany({
    where: { spaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * The board's counter is incremented in the same transaction as the insert, so
 * concurrent creates get distinct ascending numbers.
 */
export async function allocateTicketNumber(
  tx: Pick<Prisma.TransactionClient, "board">,
  boardId: string,
): Promise<number> {
  const incremented = await tx.board.update({
    where: { id: boardId },
    data: { nextNumber: { increment: 1 } },
    select: { nextNumber: true },
  });
  return incremented.nextNumber - 1;
}

export async function findTicket(
  prisma: PrismaClient,
  spaceId: string,
  board: { id: string; ticketPrefix: string },
  input: { id?: string; ref?: string },
): Promise<TicketRow | null> {
  if (input.id) {
    return prisma.ticket.findFirst({
      where: { id: input.id, spaceId, boardId: board.id },
    });
  }
  const parsed = input.ref ? parseTicketRef(input.ref, board.ticketPrefix) : null;
  if (!parsed) return null;
  return prisma.ticket.findFirst({
    where: { number: parsed.number, spaceId, boardId: board.id },
  });
}

const StoredBoardRepositoriesSchema = BoardRepositorySchema.array();

/** A shape this release does not know shows no repositories rather than failing the board. */
export function readBoardRepositories(
  row: Pick<BoardRow, "id" | "repositories">,
): BoardRepository[] {
  return readJsonColumn(
    StoredBoardRepositoriesSchema,
    row.repositories,
    { table: "boards", column: "repositories", id: row.id },
    { fallback: [] },
  );
}

export function toBoardDto(row: BoardRow): Board {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    ticketPrefix: row.ticketPrefix,
    repositories: readBoardRepositories(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Unknown or legacy status strings fall back to `todo`, so an old row still renders. */
export function coerceTicketStatus(value: string): TicketStatus {
  const parsed = TicketStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "todo";
}

/** Legacy free-text priorities fall back to `normal` so old rows keep rendering. */
function coerceTicketPriority(value: string | null | undefined): TicketPriority {
  const parsed = TicketPrioritySchema.safeParse(typeof value === "string" ? value.trim() : value);
  return parsed.success ? parsed.data : "normal";
}

/** A decision as its JSON column stores it. */
export function toDecisionJsonInput(decision: TicketDecision): Prisma.InputJsonObject {
  return {
    question: decision.question,
    options: decision.options.map((option) => ({
      id: option.id,
      label: option.label,
      ...(option.recommended ? { recommended: true } : {}),
    })),
    ...(decision.answer ? { answer: decision.answer } : {}),
    ...(decision.answeredAt ? { answeredAt: decision.answeredAt } : {}),
  };
}

export function readTicketDecision(row: Pick<TicketRow, "id" | "decision">): TicketDecision | null {
  if (row.decision == null) return null;
  return readJsonColumn(
    TicketDecisionSchema.nullable(),
    row.decision,
    { table: "tickets", column: "decision", id: row.id },
    { fallback: null },
  );
}

/** The stored Needs-you verdict; a shape this release does not know reads as not triaged. */
export function readTicketAttentionTriage(
  row: Pick<TicketRow, "id" | "attentionTriage">,
): TicketAttentionTriage | null {
  if (row.attentionTriage == null) return null;
  return readJsonColumn(
    TicketAttentionTriageSchema.nullable(),
    row.attentionTriage,
    { table: "tickets", column: "attentionTriage", id: row.id },
    { fallback: null },
  );
}

const StoredPullRequestsSchema = TicketPullRequestSchema.array();

/** A shape this release does not know shows no links rather than failing the ticket. */
export function readTicketPullRequests(
  row: Pick<TicketRow, "id" | "pullRequests">,
): TicketPullRequest[] {
  return readJsonColumn(
    StoredPullRequestsSchema,
    row.pullRequests,
    { table: "tickets", column: "pullRequests", id: row.id },
    { fallback: [] },
  );
}

/** The stored links a write builds on: a shape this release does not know stops the write. */
export function readStoredTicketPullRequests(
  row: Pick<TicketRow, "id" | "pullRequests">,
): TicketPullRequest[] {
  return readJsonColumn(
    StoredPullRequestsSchema,
    row.pullRequests,
    { table: "tickets", column: "pullRequests", id: row.id },
    "reject",
  );
}

const StoredIssuesSchema = TicketIssueSchema.array();

/** A shape this release does not know shows no issues rather than failing the ticket. */
export function readTicketIssues(row: Pick<TicketRow, "id" | "issues">): TicketIssue[] {
  return readJsonColumn(
    StoredIssuesSchema,
    row.issues,
    { table: "tickets", column: "issues", id: row.id },
    { fallback: [] },
  );
}

/** The stored issues a write builds on: a shape this release does not know stops the write. */
export function readStoredTicketIssues(row: Pick<TicketRow, "id" | "issues">): TicketIssue[] {
  return readJsonColumn(
    StoredIssuesSchema,
    row.issues,
    { table: "tickets", column: "issues", id: row.id },
    "reject",
  );
}

export function toTicketDto(row: TicketRow, ticketPrefix: string): Ticket {
  const rawWorkers = Array.isArray(row.workerBotIds) ? row.workerBotIds : [];
  const workerBotIds =
    rawWorkers.length > 0 ? rawWorkers : row.assigneeBotId ? [row.assigneeBotId] : [];
  const decision = readTicketDecision(row);
  return {
    id: row.id,
    boardId: row.boardId,
    spaceId: row.spaceId,
    number: row.number,
    ref: ticketRef(ticketPrefix, row.number),
    title: row.title,
    description: row.description,
    status: coerceTicketStatus(row.status),
    priority: coerceTicketPriority(row.priority),
    assigneeBotId: row.assigneeBotId ?? workerBotIds[0] ?? null,
    ownerUserId: row.ownerUserId ?? null,
    ownerBotId: row.ownerBotId ?? null,
    workerBotIds,
    createdByBotId: row.createdByBotId,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    ...(decision ? { decision } : {}),
    attentionTriage: readTicketAttentionTriage(row),
    pullRequests: readTicketPullRequests(row),
    issues: readTicketIssues(row),
    repository: row.repository ?? null,
  };
}

export async function listTicketComments(
  prisma: Pick<PrismaClient, "ticketComment">,
  spaceId: string,
  ticketId: string,
) {
  return prisma.ticketComment.findMany({
    where: { ticketId, spaceId },
    include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export function toTicketCommentDto(
  row: TicketCommentRow & {
    authorBot: { name: string } | null;
    authorUser: { name: string } | null;
  },
): TicketComment {
  return {
    id: row.id,
    ticketId: row.ticketId,
    body: row.body,
    authorBotId: row.authorBotId,
    authorUserId: row.authorUserId,
    authorName: row.authorBot?.name ?? row.authorUser?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const ARCHIVE_BATCH_SIZE = 500;

/**
 * Archives every done or closed ticket completed more than `afterDays` ago and returns the boards
 * that changed. A ticket completed before completion was stamped falls back to its last update.
 * The second query repeats the conditions, so a ticket reopened since the first is left alone.
 */
export async function archiveCompletedTickets(
  prisma: Pick<PrismaClient, "ticket">,
  now: Date,
  afterDays = TICKET_ARCHIVE_AFTER_DAYS,
): Promise<{ archived: number; boards: Array<{ spaceId: string; boardId: string }> }> {
  const cutoff = new Date(now.getTime() - afterDays * 24 * 60 * 60 * 1000);
  const due: Prisma.TicketWhereInput = {
    archivedAt: null,
    status: { in: ["done", "closed"] },
    OR: [{ completedAt: { lte: cutoff } }, { completedAt: null, updatedAt: { lte: cutoff } }],
  };
  const boards = new Map<string, { spaceId: string; boardId: string }>();
  let archived = 0;
  for (;;) {
    const rows = await prisma.ticket.findMany({
      where: due,
      select: { id: true, spaceId: true, boardId: true },
      orderBy: { id: "asc" },
      take: ARCHIVE_BATCH_SIZE,
    });
    if (rows.length === 0) break;
    const { count } = await prisma.ticket.updateMany({
      where: { ...due, id: { in: rows.map((row) => row.id) } },
      data: { archivedAt: now },
    });
    archived += count;
    for (const row of rows) boards.set(row.boardId, { spaceId: row.spaceId, boardId: row.boardId });
    // Rows skipped by the guard would come back forever, so a short or empty pass ends the sweep.
    if (rows.length < ARCHIVE_BATCH_SIZE || count === 0) break;
  }
  return { archived, boards: [...boards.values()] };
}
