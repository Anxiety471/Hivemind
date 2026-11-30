import type * as Db from "@rakazo/db";
import type { PrismaClient } from "@rakazo/db";
import { findModelCredential } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectiveModelRole } from "../models/model-roles.js";
import { createNeedsYouTriage } from "./needs-you-triage.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  findModelCredential: vi.fn(async () => null),
  recordUsage: vi.fn(async () => {}),
}));
vi.mock("../models/model-roles.js", () => ({
  effectiveModelRole: vi.fn(async () => ({ primary: null })),
}));
vi.mock("../models/judge-model.js", () => ({
  resolveJudgeModel: vi.fn(async () => ({
    model: { provider: "fixture-provider", id: "fixture-model", apiKey: "fixture-key" },
  })),
}));
vi.mock("./ticket-wake.js", () => ({ wakeTicketAssignee: vi.fn(async () => {}) }));
vi.mock("./ticket-queue.js", () => ({ dispatchTicketWakeViaGo: vi.fn(async () => false) }));

const UPDATED_AT = new Date("2026-01-01T00:00:00.000Z");

/** A ticket the triage reads and writes, with the Prisma calls it makes. */
function fixture(overrides: Partial<Record<string, unknown>> = {}) {
  const state = {
    row: {
      id: "ticket-1",
      boardId: "board-1",
      spaceId: "space-1",
      number: 7,
      title: "Merge PR #245",
      description: "Merge once @user confirms the docs",
      status: "blocked",
      workerBotIds: ["bot-1"],
      assigneeBotId: "bot-1",
      ownerBotId: null,
      ownerUserId: null,
      decision: null,
      attentionTriage: null,
      updatedAt: UPDATED_AT,
      board: { ticketPrefix: "RAK" },
      comments: [] as unknown[],
      ...overrides,
    },
  };
  const ticketFind = vi.fn(async () => state.row);
  const ticketUpdate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    state.row = { ...state.row, ...data };
    return state.row;
  });
  const commentCreate = vi.fn(async (_args: { data: Record<string, unknown> }) => ({}));
  const tx = {
    $queryRaw: vi.fn(async () => []),
    ticket: { findFirst: ticketFind, update: ticketUpdate },
    ticketComment: { create: commentCreate },
  };
  const prisma = {
    ticket: { findFirst: ticketFind },
    bot: {
      findMany: vi.fn(async () => [
        { id: "bot-1", name: "Dev", userId: "user-1", modelProvider: null, modelId: null },
      ]),
    },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return { state, prisma, ticketUpdate, commentCreate };
}

/**
 * The triage with a chat model replying `reply`, or, given `decision`, with a decision model
 * connected for the approval role that answers `decision` for the ticket's questions.
 */
function setup(
  reply: string | undefined,
  overrides?: Partial<Record<string, unknown>>,
  decision?: Record<string, unknown>,
) {
  const { state, prisma, ticketUpdate, commentCreate } = fixture(overrides);
  const run = vi.fn(async function* () {
    if (reply !== undefined) yield { type: "done", text: reply };
  });
  const endpoint = vi.fn<typeof fetch>(async () =>
    Response.json({ model: "jev-1.14.0", answers: decision }),
  );
  if (decision) {
    vi.mocked(effectiveModelRole).mockResolvedValue({
      primary: { provider: "typesafe", modelId: "jev-1.14.0" },
    } as never);
    vi.mocked(findModelCredential).mockResolvedValue({} as never);
    vi.stubGlobal("fetch", endpoint);
  }
  const jobs = { cancel: vi.fn(async () => {}) };
  const boardEvents = { notify: vi.fn(async () => {}) };
  const triage = createNeedsYouTriage({
    prisma: prisma as unknown as PrismaClient,
    jobs: jobs as never,
    runtime: { run } as never,
    secrets: {} as never,
    boardEvents: boardEvents as never,
    judge: { deploymentProvider: "fixture-provider", deploymentModel: "fixture-model" },
  });
  /** How many times a model judged the ticket, by either path. */
  const judged = () => run.mock.calls.length + endpoint.mock.calls.length;
  return { state, triage, judged, ticketUpdate, commentCreate, jobs, boardEvents };
}

const noul = (p: number) => ({ type: "noul", noul: p });
/** A calibrated answer: a bot can likely take the next step, and no person blocker is likely. */
const BOT_CAN_DO = {
  bot_can_do: noul(0.92),
  credential: noul(0.02),
  payment: noul(0.01),
  irreversible: noul(0.05),
  preference: noul(0.06),
  physical: noul(0.01),
};

/** A chat model's reply answering yes to the given triage questions and no to the rest. */
function chatSaysYes(...yes: string[]): string {
  const ids = Object.keys(BOT_CAN_DO);
  return JSON.stringify({
    answers: Object.fromEntries(ids.map((id) => [id, yes.includes(id) ? "yes" : "no"])),
  });
}

describe("needs-you triage", () => {
  beforeEach(() => {
    vi.mocked(wakeTicketAssignee).mockClear();
  });
  afterEach(() => {
    vi.mocked(effectiveModelRole).mockResolvedValue({ primary: null } as never);
    vi.mocked(findModelCredential).mockResolvedValue(null);
    vi.unstubAllGlobals();
  });

  it("hands a bot-doable ticket back to its bot once, and does not repeat it for the same version", async () => {
    const s = setup(undefined, undefined, BOT_CAN_DO);

    const first = await s.triage.triageTicket("space-1", "ticket-1");
    expect(first).toEqual({ status: "triaged", verdict: "bot_can_proceed", steered: true });
    expect(s.state.row.ownerBotId).toBe("bot-1");
    expect(s.commentCreate).toHaveBeenCalledTimes(1);
    expect(s.commentCreate.mock.calls[0]?.[0]).toMatchObject({
      data: expect.objectContaining({ authorBotId: null, authorUserId: null }),
    });
    expect(wakeTicketAssignee).toHaveBeenCalledTimes(1);
    expect(wakeTicketAssignee).toHaveBeenCalledWith(expect.anything(), {
      spaceId: "space-1",
      ticketId: "ticket-1",
      botId: "bot-1",
      note: expect.stringContaining("does not need the owner"),
    });
    expect(s.jobs.cancel).toHaveBeenCalledWith("needs-you-triage:ticket-1");

    // The steer moved the ticket to a new version; the same version is never judged or woken twice.
    const again = await s.triage.triageTicket("space-1", "ticket-1");
    expect(again.status).toBe("cached");
    expect(s.judged()).toBe(1);
    expect(wakeTicketAssignee).toHaveBeenCalledTimes(1);
    expect(s.commentCreate).toHaveBeenCalledTimes(1);
  });

  it("never steers on a chat model's pick, which carries no calibrated probability", async () => {
    const s = setup(chatSaysYes("bot_can_do"));
    const result = await s.triage.triageTicket("space-1", "ticket-1");
    expect(result).toEqual({ status: "triaged", verdict: "needs_person", steered: false });
    expect(wakeTicketAssignee).not.toHaveBeenCalled();
    expect(s.commentCreate).not.toHaveBeenCalled();
  });

  it("leaves a ticket with the person, stores the category, and keeps its version", async () => {
    const s = setup(chatSaysYes("credential"));
    const result = await s.triage.triageTicket("space-1", "ticket-1");
    expect(result).toEqual({ status: "triaged", verdict: "needs_person", steered: false });
    expect(s.state.row.attentionTriage).toMatchObject({
      verdict: "needs_person",
      category: "credential",
      ticketUpdatedAt: UPDATED_AT.toISOString(),
    });
    expect(s.state.row.updatedAt).toEqual(UPDATED_AT);
    expect(wakeTicketAssignee).not.toHaveBeenCalled();
    expect(s.commentCreate).not.toHaveBeenCalled();
    expect(await s.triage.triageTicket("space-1", "ticket-1")).toEqual({
      status: "cached",
      verdict: "needs_person",
      steered: false,
    });
    expect(s.judged()).toBe(1);
  });

  it("keeps the ticket with the person when the model output is not an answer", async () => {
    const s = setup("I think the bot can handle this.");
    const result = await s.triage.triageTicket("space-1", "ticket-1");
    expect(result).toEqual({ status: "triaged", verdict: "needs_person", steered: false });
    expect(s.state.row.attentionTriage).toMatchObject({
      verdict: "needs_person",
      category: "unsure",
      model: "unavailable",
    });
    expect(wakeTicketAssignee).not.toHaveBeenCalled();
    // A failed judgment is tried again on the next check of the same version.
    await s.triage.triageTicket("space-1", "ticket-1");
    expect(s.judged()).toBe(2);
  });

  it("never steers the same ticket twice: a bot that hands it back stays with the person", async () => {
    const s = setup(undefined, undefined, BOT_CAN_DO);
    await s.triage.triageTicket("space-1", "ticket-1");
    expect(wakeTicketAssignee).toHaveBeenCalledTimes(1);
    expect(s.judged()).toBe(1);
    const steeredAt = s.state.row.updatedAt as Date;

    // The bot could not finish and wrote the ticket back, still waiting on the owner.
    s.state.row.updatedAt = new Date(steeredAt.getTime() + 60_000);
    const back = await s.triage.triageTicket("space-1", "ticket-1");
    expect(back).toEqual({ status: "triaged", verdict: "needs_person", steered: false });
    expect(s.judged()).toBe(1);
    expect(wakeTicketAssignee).toHaveBeenCalledTimes(1);
    expect(s.commentCreate).toHaveBeenCalledTimes(1);
    expect(s.state.row.attentionTriage).toMatchObject({
      verdict: "needs_person",
      category: "returned",
      steerCount: 1,
      steeredAt: steeredAt.toISOString(),
    });

    // A later version keeps the count, so the ticket is not steered again either.
    s.state.row.updatedAt = new Date(steeredAt.getTime() + 120_000);
    await s.triage.triageTicket("space-1", "ticket-1");
    expect(s.judged()).toBe(1);
    expect(wakeTicketAssignee).toHaveBeenCalledTimes(1);
    expect(s.state.row.attentionTriage).toMatchObject({ category: "returned", steerCount: 1 });
  });

  it("skips a ticket that is not waiting on the person", async () => {
    const s = setup(chatSaysYes("bot_can_do"), { status: "doing", attentionTriage: null });
    expect(await s.triage.triageTicket("space-1", "ticket-1")).toEqual({ status: "skipped" });
    expect(s.judged()).toBe(0);
    expect(s.ticketUpdate).not.toHaveBeenCalled();
  });
});
