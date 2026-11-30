/**
 * Needs-you triage cases: the ticket writes that leave (or stop being) a Needs-you candidate.
 *
 * TypeScript triages a candidate in the process that wrote it (ticket-tools.ts syncNeedsYouBackup,
 * then the change notifier's needsYou.triageTicket) and stores `attentionTriage` on the ticket. Go
 * never runs the decision model: it records the worker's own `ticket.needs-you-triage` job in the
 * write's transaction (the 30 s backup `needs-you-triage:<id>`, 3 attempts) and an immediate
 * `needs-you-triage-direct:<id>` job (1 attempt) standing in for the notifier call, and the TS worker
 * runs them. So the two sides cannot be compared row for row; each case pins both halves:
 *
 *   - TypeScript side: the verdict its triage stored (attention state), after the response.
 *   - Go side: the graphile_worker rows the write left (key, task, payload, attempts, due time),
 *     `attentionTriage` still null, and then the TypeScript triage run on exactly the payload Go
 *     queued, which must store the verdict TypeScript's own write stored. That replay is the
 *     worker handler (background-job-handlers.ts `ticket.needs-you-triage`) applied to Go's job.
 *
 * A write that leaves no candidate must leave no backup row on Go and no attention state on
 * TypeScript. The harness runs TypeScript with the in-memory queue, which keeps no rows and whose
 * cancelIn is a no-op, so a stale-job cancel cannot be compared here; the Go integration tests
 * (internal/integration/tickets_needsyou_test.go) assert it against the TypeScript oracle.
 */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createNeedsYouTriage } from "../../../packages/adapters/src/tasks/needs-you-triage.js";
import { unwrapJobPayload } from "../../../packages/logging/src/jobs.js";
import type { Case, Seeded } from "./contract.mts";

type System = any;

const OLD = new Date(Date.UTC(2021, 0, 1));

const BACKUP_DELAY_MS = 30_000;
// The row's run_at is the write's clock plus 30 s; the harness reads it moments after the write.
const DELAY_SLACK_MS = 10_000;

// The stored form (contract-lane-h-tickets.mts storedDecision): three options, ids and a pick.
const decision = {
  question: "Keep tarballs?",
  options: [
    { id: "choice-1", label: "Skip tarballs", recommended: true },
    { id: "choice-2", label: "Store bundles" },
    { id: "choice-3", label: "Keep both" },
  ],
};

/** What the verdict means, without the clocks that differ per side. */
function verdictOf(raw: any) {
  assert.ok(raw && typeof raw === "object", "attentionTriage is stored");
  assert.equal(typeof raw.triagedAt, "string");
  assert.equal(typeof raw.ticketUpdatedAt, "string");
  return {
    verdict: raw.verdict,
    category: raw.category,
    model: raw.model,
    probabilities: raw.probabilities,
    rubricVersion: raw.rubricVersion,
  };
}

export function tkNeedsYouCases(system: System, handles: any): Case[] {
  /** The TypeScript side's stored verdict per case, compared by the Go side's replay. */
  const tsVerdicts = new Map<string, unknown>();

  const seedTicket =
    (options: { status?: string; title?: string; withDecision?: boolean; board?: boolean } = {}) =>
    async (seeded: Seeded) => {
      await system.user.update({ where: { id: seeded.userId }, data: { labs: ["board"] } });
      const spaceId = seeded.spaces[0];
      await system.board.create({
        data: {
          id: `${seeded.userId}-tkbd`,
          spaceId,
          name: "Board",
          ticketPrefix: "RAK",
          nextNumber: 2,
          createdAt: OLD,
          updatedAt: OLD,
        },
      });
      if (options.board === false) return;
      await system.ticket.create({
        data: {
          id: `${seeded.userId}-tkt`,
          boardId: `${seeded.userId}-tkbd`,
          spaceId,
          number: 1,
          title: options.title ?? "First",
          status: options.status ?? "todo",
          priority: "normal",
          ...(options.withDecision ? { decision } : {}),
          createdByUserId: seeded.userId,
          createdAt: OLD,
          updatedAt: OLD,
        },
      });
    };

  const ticketIdOf = (seeded: Seeded, result: { body: any }, created: boolean) =>
    created ? (result.body?.json?.id as string) : `${seeded.userId}-tkt`;

  const attentionOf = (ticketId: string) =>
    system.ticket
      .findUnique({ where: { id: ticketId }, select: { attentionTriage: true } })
      .then((row: any) => row?.attentionTriage ?? null);

  const jobsFor = (ticketId: string) =>
    system.$queryRaw`
      SELECT j.key AS key, t.identifier AS task, j.max_attempts AS "maxAttempts",
             j.attempts AS attempts, j.run_at AS "runAt", j.payload AS payload
        FROM graphile_worker._private_jobs j
        JOIN graphile_worker._private_tasks t ON t.id = j.task_id
       WHERE j.key IN (${`needs-you-triage:${ticketId}`}, ${`needs-you-triage-direct:${ticketId}`})
       ORDER BY j.key` as Promise<any[]>;

  /**
   * `candidate`: the write leaves a Needs-you ticket. `backup`: it also (re)arms the backup job,
   * which a comment does not (commentTicket only reaches the notifier).
   */
  const needsYouCase = (
    procedure: string,
    name: string,
    input: unknown,
    seed: Case["seed"],
    options: { candidate: boolean; backup?: boolean; created?: boolean },
  ): Case => {
    const caseName = `tkn-${name}`;
    return {
      name: caseName,
      procedure,
      input,
      seed,
      // A create has a database-generated id, so its board signal names a different id per side.
      ...(options.created ? { ignoreSignals: true } : { triageSignal: options.candidate }),
      check: async ({ seeded, result, side }) => {
        assert.equal(result.status, 200, `${caseName}: the write itself succeeds`);
        const id = ticketIdOf(seeded, result, options.created === true);
        assert.ok(id, `${caseName}: ticket id`);
        if (side === "ts") {
          if (!options.candidate) {
            // Triage only judges a candidate; give a wrongly started one time to show itself.
            await sleep(600);
            assert.equal(await attentionOf(id), null, `${caseName}: TypeScript stored no verdict`);
            return;
          }
          // The triage runs after the response and is not awaited; wait for its verdict.
          let stored: unknown = null;
          for (let attempt = 0; attempt < 50 && !stored; attempt += 1) {
            stored = await attentionOf(id);
            if (!stored) await sleep(100);
          }
          tsVerdicts.set(caseName, verdictOf(stored));
          return;
        }
        const rows = await jobsFor(id);
        const spaceId = seeded.spaces[0];
        if (!options.candidate) {
          assert.deepEqual(rows, [], `${caseName}: Go queued no triage job`);
          assert.equal(await attentionOf(id), null, `${caseName}: Go stored no verdict`);
          return;
        }
        assert.equal(
          await attentionOf(id),
          null,
          `${caseName}: Go leaves the verdict to the worker job`,
        );
        const byKey = new Map(rows.map((row) => [row.key as string, row]));
        const backup = byKey.get(`needs-you-triage:${id}`);
        const direct = byKey.get(`needs-you-triage-direct:${id}`);
        assert.equal(rows.length, options.backup === false ? 1 : 2, `${caseName}: job rows`);
        assert.ok(direct, `${caseName}: direct triage job`);
        assert.equal(direct.task, "ticket.needs-you-triage");
        assert.equal(direct.maxAttempts, 1);
        assert.deepEqual(unwrapJobPayload(direct.payload).payload, { spaceId, ticketId: id });
        if (options.backup === false) {
          assert.equal(backup, undefined, `${caseName}: a comment leaves the backup alone`);
        } else {
          assert.ok(backup, `${caseName}: backup job`);
          assert.equal(backup.task, "ticket.needs-you-triage");
          assert.equal(backup.maxAttempts, 3);
          assert.equal(backup.attempts, 0);
          assert.deepEqual(unwrapJobPayload(backup.payload).payload, { spaceId, ticketId: id });
          const due = new Date(backup.runAt).getTime() - Date.now();
          assert.ok(
            Math.abs(due - BACKUP_DELAY_MS) <= DELAY_SLACK_MS,
            `${caseName}: backup due in ${due} ms, not ~${BACKUP_DELAY_MS}`,
          );
        }
        // The worker runs the queued job: the TypeScript triage, on the payload Go queued.
        const triage = createNeedsYouTriage({
          prisma: system,
          jobs: handles.jobs,
          runtime: handles.runtime,
          secrets: {} as never,
          boardEvents: { notify: async () => {} } as never,
          judge: {},
        } as never);
        const replayed = await triage.triageTicket(spaceId, id);
        assert.equal(replayed.status, "triaged", `${caseName}: the worker's triage ran`);
        assert.deepEqual(
          verdictOf(await attentionOf(id)),
          tsVerdicts.get(caseName),
          `${caseName}: the worker stores the verdict TypeScript's write stored`,
        );
      },
    };
  };

  return [
    needsYouCase(
      "tickets.update",
      "update-to-blocked-with-decision",
      { id: "__s-tkt__", status: "blocked" },
      seedTicket({ status: "todo", withDecision: true }),
      { candidate: true },
    ),
    needsYouCase(
      "tickets.update",
      "update-title-mentions-user",
      { id: "__s-tkt__", title: "Needs a call from @user", status: "review" },
      seedTicket({ status: "todo" }),
      { candidate: true },
    ),
    needsYouCase(
      "tickets.update",
      "update-to-review-neutral",
      { id: "__s-tkt__", status: "review" },
      seedTicket({ status: "todo" }),
      { candidate: false },
    ),
    needsYouCase(
      "tickets.update",
      "update-leaves-needs-you",
      { id: "__s-tkt__", status: "todo" },
      seedTicket({ status: "blocked", withDecision: true }),
      { candidate: false },
    ),
    needsYouCase(
      "tickets.update",
      "update-priority-keeps-needs-you",
      { id: "__s-tkt__", priority: "high" },
      seedTicket({ status: "blocked", withDecision: true }),
      { candidate: true },
    ),
    needsYouCase(
      "tickets.move",
      "move-to-blocked-with-decision",
      { id: "__s-tkt__", status: "blocked" },
      seedTicket({ status: "todo", withDecision: true }),
      { candidate: true },
    ),
    needsYouCase(
      "tickets.move",
      "move-to-review-mentions-user",
      { id: "__s-tkt__", status: "review" },
      seedTicket({ status: "todo", title: "Waiting on @user" }),
      { candidate: true },
    ),
    needsYouCase(
      "tickets.move",
      "move-to-done-with-decision",
      { id: "__s-tkt__", status: "done" },
      seedTicket({ status: "blocked", withDecision: true }),
      { candidate: false },
    ),
    needsYouCase(
      "tickets.move",
      "move-to-doing",
      { id: "__s-tkt__", status: "doing" },
      seedTicket({ status: "todo" }),
      { candidate: false },
    ),
    needsYouCase(
      "tickets.create",
      "create-with-decision-starts-todo",
      {
        title: "Ship it?",
        decision: {
          question: "Ship to prod now?",
          options: ["Canary 10%", "Full deploy", "Hold until Monday"],
          recommended: "Canary 10%",
        },
      },
      seedTicket({ board: false }),
      { candidate: false, created: true },
    ),
    needsYouCase(
      "tickets.create",
      "create-plain",
      { title: "Plain todo" },
      seedTicket({ board: false }),
      { candidate: false, created: true },
    ),
    needsYouCase(
      "tickets.create",
      "create-mentions-user",
      { title: "Ask @user about the budget" },
      seedTicket({ board: false }),
      { candidate: false, created: true },
    ),
    needsYouCase(
      "tickets.decide",
      "decide-settles-the-ticket",
      { ticketId: "__s-tkt__", optionId: "choice-1" },
      seedTicket({ status: "blocked", withDecision: true }),
      { candidate: false },
    ),
    needsYouCase(
      "tickets.comment",
      "comment-on-needs-you-ticket",
      { ticketId: "__s-tkt__", body: "Any news?" },
      seedTicket({ status: "blocked", withDecision: true }),
      { candidate: true, backup: false },
    ),
    needsYouCase(
      "tickets.comment",
      "comment-on-plain-ticket",
      { ticketId: "__s-tkt__", body: "Just a note" },
      seedTicket({ status: "doing" }),
      { candidate: false },
    ),
  ];
}
