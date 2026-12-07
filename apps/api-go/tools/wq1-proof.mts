/**
 * Cross-language proof for lane W-Q1: the Go graphile-worker consumer.
 *
 *   A  Publisher parity. Every TypeScript job constructor and the Go constructor
 *      of the same name build the same job, and the job row each leaves in
 *      graphile_worker._private_jobs (through enqueue, enqueueIn, enqueueManyIn)
 *      is the same.
 *   B  Consumer differential. graphile-worker 0.18.0's own run() and the Go runner
 *      consume identical jobs: claim order, backoff, attempts, last_error,
 *      exhaustion, one-at-a-time named queues.
 *   C  Handler differential. TypeScript expireRunSecrets and the Go run.forget-secrets
 *      handler leave the same database and the same rakazo_events frames after the
 *      same seeded scenario.
 *   D  Test-only P2 partition. A TypeScript run() whose task list omits
 *      run.forget-secrets and the Go consumer that owns only it never run the same
 *      job and never miss one. No production file is changed for this.
 *
 * Disposable fixture database only (it deletes the jobs it creates):
 *   DATABASE_URL=... ENCRYPTION_KEY=test-key CONTENT_ENCRYPTION=off \
 *   GO_PROOF_BIN=/tmp/wq1-jobsproof \
 *   node_modules/.bin/tsx apps/api-go/tools/wq1-proof.mts
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import * as jobs from "../../../packages/adapter-kit/src/background-jobs.js";
import { PostgresRealtimeFanout } from "../../../packages/adapters/src/notifications/realtime.js";
import { GraphileJobPublisher } from "../../../packages/adapters/src/runs/wakeups/wakeup.js";
import { secretCleanupJob } from "../../../packages/adapters/src/secrets/secret-cleanup.js";
import { expireRunSecrets } from "../../../packages/adapters/src/secrets/run-secrets-expiry.js";
import {
  asSystem,
  createDb,
  createThreadEvents,
  runAsTenant,
} from "../../../packages/db/src/index.js";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const GO_PROOF_BIN = process.env.GO_PROOF_BIN;
if (!GO_PROOF_BIN) throw new Error("GO_PROOF_BIN is required");
if (/:5432\//.test(DATABASE_URL)) throw new Error("refusing to run against :5432; this proof deletes jobs and needs a disposable fixture");
if (!process.env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY is required (a test key)");
process.env.CONTENT_ENCRYPTION ??= "off";
if (process.env.CONTENT_ENCRYPTION !== "off") {
  throw new Error("this proof compares message blocks as stored: run it with CONTENT_ENCRYPTION=off");
}

// A job queue the proof did not create must not be touched.
const requireFromAdapters = createRequire(new URL("../../../packages/adapters/package.json", import.meta.url));
const graphileWorker = requireFromAdapters("graphile-worker") as typeof import("graphile-worker");

// ---------------------------------------------------------------- Go driver
const child = spawn(GO_PROOF_BIN, [], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, DATABASE_URL },
});
process.on("exit", () => child.kill());
const lines = createInterface({ input: child.stdout! });
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
let nextRequest = 0;
lines.on("line", (line) => {
  const message = JSON.parse(line);
  const waiter = pending.get(message.id);
  if (!waiter) throw new Error(`unexpected response id ${message.id}`);
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(message.error));
  else waiter.resolve(message);
});
child.on("exit", (code) => {
  for (const waiter of pending.values()) waiter.reject(new Error(`go proof exited ${code}`));
  pending.clear();
});
function go(request: Record<string, unknown>): Promise<any> {
  const id = nextRequest++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin!.write(`${JSON.stringify({ ...request, id })}\n`);
  });
}
async function goError(request: Record<string, unknown>): Promise<string> {
  try {
    await go(request);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

// ---------------------------------------------------------------- database
const { prisma, pool } = createDb(DATABASE_URL);
const system = asSystem(prisma);
const publisher = new GraphileJobPublisher(pool);
const tag = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const results: string[] = [];
function pass(name: string) {
  results.push(name);
  console.log(`ok   ${name}`);
}

/** Sorted-key JSON, so two equal objects print alike whatever their key order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

// ================================================================ A: publisher parity
const at = "2031-05-06T07:08:09.123Z";
const later = new Date(at);
const ref = `secret-ref-${tag}`;

interface Case {
  name: string;
  args: Record<string, unknown>;
  ts: () => jobs.BackgroundJob | Promise<jobs.BackgroundJob>;
  /** run.continue is never enqueued in a transaction, by either language. */
  txRefused?: boolean;
  /** Without an availableAt the row's run_at is the insert time, so it is compared by closeness. */
  runsNow?: boolean;
}
const id = (name: string) => `${name}-${tag}`;
const cases: Case[] = [
  {
    // The no-raw-run-wake ratchet bans calling runContinueJob outside the wake path, so the job is
    // written out as that constructor returns it (name, payload, runJobKey).
    name: "runContinueJob",
    args: { runId: id("run") },
    ts: () => ({ name: "run.continue", payload: { runId: id("run") }, replaceKey: jobs.runJobKey(id("run")) }),
    txRefused: true,
  },
  { name: "routineWakeupJob", args: { routineId: id("rt"), scheduledFor: at }, ts: () => jobs.routineWakeupJob(id("rt"), later) },
  { name: "routineRetryJob", args: { runId: id("run"), availableAt: at }, ts: () => jobs.routineRetryJob(id("run"), later) },
  {
    name: "computerUpdateJob",
    args: { updateId: id("up") },
    ts: () => ({ name: "computer.update", payload: { updateId: id("up") }, replaceKey: `computer.update:${id("up")}` }),
    runsNow: true,
  },
  { name: "computerSleepJob", args: { computerId: id("pc"), availableAt: at }, ts: () => jobs.computerSleepJob(id("pc"), later) },
  {
    name: "computerControlExpireJob",
    args: { computerId: id("pc"), leaseId: id("lease"), availableAt: at },
    ts: () => jobs.computerControlExpireJob(id("pc"), id("lease"), later),
  },
  { name: "skillTeachingExpireJob", args: { skillId: id("sk"), availableAt: at }, ts: () => jobs.skillTeachingExpireJob(id("sk"), later) },
  { name: "runForgetSecretsJob", args: { runId: id("run"), availableAt: at }, ts: () => jobs.runForgetSecretsJob(id("run"), later) },
  { name: "callExpireJob", args: { threadId: id("th"), callId: id("call"), availableAt: at }, ts: () => jobs.callExpireJob(id("th"), id("call"), later) },
  { name: "historyCompactJob", args: { threadId: id("th") }, ts: () => jobs.historyCompactJob(id("th")), runsNow: true },
  { name: "historyCompactJob", args: { threadId: id("th"), userId: id("u") }, ts: () => jobs.historyCompactJob(id("th"), id("u")), runsNow: true },
  { name: "messagingSendJob", args: { outboundId: id("out"), availableAt: at }, ts: () => jobs.messagingSendJob(id("out"), later) },
  { name: "messagingReplyJob", args: { runId: id("run") }, ts: () => jobs.messagingReplyJob(id("run")), runsNow: true },
  { name: "messagingReplyJob", args: { runId: id("run"), availableAt: at }, ts: () => jobs.messagingReplyJob(id("run"), later) },
  { name: "teamChatEngageJob", args: { externalMessageId: id("ext"), availableAt: at }, ts: () => jobs.teamChatEngageJob(id("ext"), later) },
  { name: "teamChatAmbientJob", args: { conversationId: id("conv"), availableAt: at }, ts: () => jobs.teamChatAmbientJob(id("conv"), later) },
  {
    name: "needsYouTriageJob",
    args: { spaceId: id("sp"), ticketId: id("tk"), availableAt: at },
    ts: () => jobs.needsYouTriageJob({ spaceId: id("sp"), ticketId: id("tk") }, later),
  },
  {
    name: "memoryPurgeHistoryJob",
    args: { spaceId: id("sp"), userId: id("u"), botId: id("bot"), threadId: id("th"), generations: [1, 4], connectionIdentity: "ident" },
    ts: () =>
      jobs.memoryPurgeHistoryJob({
        spaceId: id("sp"), userId: id("u"), botId: id("bot"), threadId: id("th"), generations: [1, 4], connectionIdentity: "ident",
      } as any),
    runsNow: true,
  },
  {
    name: "connectionCleanupJob",
    args: { payload: { spaceId: id("sp"), userId: id("u"), connectorId: id("cn"), provider: "p\u2028q", ref: "r\"<>&" }, availableAt: at },
    ts: () =>
      jobs.connectionCleanupJob(
        { spaceId: id("sp"), userId: id("u"), connectorId: id("cn"), provider: "p\u2028q", ref: "r\"<>&" } as any,
        later,
      ),
  },
  {
    name: "connectionCleanupJob",
    args: { payload: { spaceId: id("sp"), userId: id("u"), connectorId: id("cn"), provider: "github" } },
    ts: () => jobs.connectionCleanupJob({ spaceId: id("sp"), userId: id("u"), connectorId: id("cn"), provider: "github" } as any),
    runsNow: true,
  },
  {
    name: "machineCleanupJob",
    args: { machine: { provider: "fly", machineId: id("m"), homeKey: "home" }, availableAt: at },
    ts: () => jobs.machineCleanupJob({ provider: "fly", machineId: id("m"), homeKey: "home" }, later),
  },
  {
    name: "machineCleanupJob",
    args: { machine: { provider: "fly", machineId: id("m2") }, availableAt: at },
    ts: () => jobs.machineCleanupJob({ provider: "fly", machineId: id("m2") }, later),
  },
  {
    name: "memoryRetainTurnJob",
    args: { runId: id("run"), messageIds: [id("m1"), id("m2")] },
    ts: () => jobs.memoryRetainTurnJob(id("run"), [id("m1"), id("m2")]),
    runsNow: true,
  },
  {
    name: "memoryRetainTurnJob",
    args: {
      runId: id("run"), messageIds: [id("m1")], availableAt: at,
      pending: {
        token: "tok", unconfirmed: true, generation: 3, checks: 2, connectionIdentity: "ident",
        source: { spaceId: id("sp"), userId: id("u"), botId: id("bot"), threadId: id("th") },
      },
    },
    ts: () =>
      jobs.memoryRetainTurnJob(id("run"), [id("m1")], {
        availableAt: later,
        pending: {
          token: "tok", unconfirmed: true, generation: 3, checks: 2, connectionIdentity: "ident",
          source: { spaceId: id("sp"), userId: id("u"), botId: id("bot"), threadId: id("th") },
        } as any,
      }),
  },
  { name: "taskDetectJob", args: { runId: id("run"), messageIds: [id("m1")] }, ts: () => jobs.taskDetectJob(id("run"), [id("m1")]), runsNow: true },
  { name: "taskDetectJob", args: { runId: id("run2") }, ts: () => jobs.taskDetectJob(id("run2")), runsNow: true },
  {
    name: "pushReceiptJob",
    args: { payload: { userId: id("u"), ticketId: id("tkt"), tokenDigest: "dg" }, availableAt: at },
    ts: () => jobs.pushReceiptJob({ userId: id("u"), ticketId: id("tkt"), tokenDigest: "dg" } as any, later),
  },
  { name: "cloudAgentPollJob", args: { payload: { agentId: id("ag") }, availableAt: at }, ts: () => jobs.cloudAgentPollJob({ agentId: id("ag") } as any, later) },
  { name: "cloudAgentPollJob", args: { payload: { agentId: id("ag2") } }, ts: () => jobs.cloudAgentPollJob({ agentId: id("ag2") } as any), runsNow: true },
  { name: "purchasePollJob", args: { purchaseId: id("pur"), availableAt: at }, ts: () => jobs.purchasePollJob(id("pur"), later) },
  { name: "purchasePollJob", args: { purchaseId: id("pur2") }, ts: () => jobs.purchasePollJob(id("pur2")), runsNow: true },
  { name: "mediaPollJob", args: { jobId: id("md"), availableAt: at }, ts: () => jobs.mediaPollJob(id("md"), later) },
  { name: "mediaPollJob", args: { jobId: id("md2") }, ts: () => jobs.mediaPollJob(id("md2")), runsNow: true },
  {
    name: "secretCleanupJob",
    args: { cleanup: { kind: "vault", recordId: id("rec"), ref }, availableAt: at },
    ts: () => secretCleanupJob({ kind: "vault", recordId: id("rec"), ref } as any, later),
  },
  {
    name: "secretCleanupJob",
    args: { cleanup: { kind: "vault", recordId: id("rec"), ref } },
    ts: () => secretCleanupJob({ kind: "vault", recordId: id("rec"), ref } as any),
    runsNow: true,
  },
];

function view(job: jobs.BackgroundJob) {
  return {
    name: job.name,
    payload: job.payload,
    availableAt: job.availableAt?.toISOString() ?? null,
    replaceKey: job.replaceKey ?? null,
    maxAttempts: job.maxAttempts ?? null,
    queueName: job.queueName ?? null,
  };
}

interface Row {
  task_identifier: string;
  queue_name: string | null;
  key: string | null;
  payload: any;
  run_at: Date;
  max_attempts: number;
  priority: number;
  attempts: number;
  flags: unknown;
  revision: number;
  locked_by: string | null;
  last_error: string | null;
}
const rowColumns = `t.identifier as task_identifier, q.queue_name, j.key, j.payload::text as payload, j.run_at, j.max_attempts, j.priority,
  j.attempts, j.flags, j.revision, j.locked_by, j.last_error`;
const rowFrom = `graphile_worker._private_jobs j
  join graphile_worker._private_tasks t on t.id = j.task_id
  left join graphile_worker._private_job_queues q on q.id = j.job_queue_id`;

/** The row as graphile stores it, minus what is random by design. */
function normalizeRow(row: Row, runsNow: boolean) {
  const payload = JSON.parse(row.payload);
  const log = payload.__rakazoLog;
  assert.ok(log && log.v === 1, `payload carries the __rakazoLog sidecar: ${row.payload}`);
  assert.match(String(log.correlation.jobId), /^[0-9a-f-]{36}$/, "correlation.jobId is a uuid");
  assert.match(String(log.correlation.traceId), /^[0-9a-f]{32}$/, "correlation.traceId is 32 hex");
  assert.deepEqual(Object.keys(log).sort(), ["correlation", "v"]);
  delete payload.__rakazoLog;
  return canonical({
    task: row.task_identifier, queue: row.queue_name, key: row.key, payload,
    runAt: runsNow ? "now" : row.run_at.toISOString(),
    maxAttempts: row.max_attempts, priority: row.priority, attempts: row.attempts,
    flags: row.flags, revision: row.revision, lockedBy: row.locked_by, lastError: row.last_error,
  });
}

async function highWater(): Promise<number> {
  const result = await pool.query("select coalesce(max(id), 0)::bigint::text as id from graphile_worker._private_jobs");
  return Number(result.rows[0].id);
}
async function newRows(mark: number): Promise<Row[]> {
  const result = await pool.query(
    `select ${rowColumns} from ${rowFrom} where j.id > $1 order by j.id`,
    [mark],
  );
  return result.rows;
}
async function removeRowsAfter(mark: number) {
  await pool.query("delete from graphile_worker._private_jobs where id > $1", [mark]);
}
function withinSeconds(a: Date, b: Date, seconds: number) {
  return Math.abs(a.getTime() - b.getTime()) <= seconds * 1000;
}

async function publisherParity() {
  let count = 0;
  for (const one of cases) {
    const label = `${one.name}(${JSON.stringify(one.args).slice(0, 60)})`;
    const tsJob = await one.ts();
    const goBack = await go({ op: "construct", case: { name: one.name, args: one.args } });
    assert.deepEqual(canonical(goBack.job), canonical(view(tsJob)), `constructor ${label}`);

    for (const path of ["enqueueIn", "enqueue"] as const) {
      if (one.txRefused && path === "enqueueIn") continue;
      const mark = await highWater();
      const before = new Date();
      if (path === "enqueueIn") await system.$transaction(async (tx) => publisher.enqueueIn(tx as any, tsJob));
      else await publisher.enqueue(tsJob);
      const [tsRow, ...tsExtra] = await newRows(mark);
      await removeRowsAfter(mark);
      assert.equal(tsExtra.length, 0, `TS ${path} left one row for ${label}`);

      const mark2 = await highWater();
      if (one.txRefused) {
        const refused = await goError({ op: "enqueue", case: { name: one.name, args: one.args } });
        assert.match(refused, /run\.continue|transaction/i, `Go refuses ${label} in a transaction`);
        continue;
      }
      await go({ op: "enqueue", case: { name: one.name, args: one.args } });
      const [goRow, ...goExtra] = await newRows(mark2);
      await removeRowsAfter(mark2);
      assert.equal(goExtra.length, 0, `Go left one row for ${label}`);
      assert.deepEqual(normalizeRow(goRow, !!one.runsNow), normalizeRow(tsRow, !!one.runsNow), `row ${path} ${label}`);
      if (one.runsNow) {
        assert.ok(withinSeconds(goRow.run_at, before, 30), `${label}: run_at is the insert time`);
        assert.ok(withinSeconds(goRow.run_at, tsRow.run_at, 30));
      }
      count++;
    }
  }
  pass(`A1 publisher parity: ${cases.length} constructor cases, ${count} job rows equal (constructor output, enqueueIn and enqueue)`);

  // enqueueManyIn: one key twice keeps the first slot and the last content.
  const batch = [
    { name: "routineRetryJob", args: { runId: id("b1"), availableAt: at } },
    { name: "taskDetectJob", args: { runId: id("b2") } },
    { name: "routineRetryJob", args: { runId: id("b1"), availableAt: "2032-01-01T00:00:00.000Z" } },
    { name: "callExpireJob", args: { threadId: id("b3"), callId: "c", availableAt: at } },
    { name: "pushReceiptJob", args: { payload: { userId: "u", ticketId: "t", tokenDigest: "d" }, availableAt: at } },
    { name: "pushReceiptJob", args: { payload: { userId: "u", ticketId: "t", tokenDigest: "d" }, availableAt: at } },
  ];
  const tsBatch = [
    jobs.routineRetryJob(id("b1"), later),
    jobs.taskDetectJob(id("b2")),
    jobs.routineRetryJob(id("b1"), new Date("2032-01-01T00:00:00.000Z")),
    jobs.callExpireJob(id("b3"), "c", later),
    jobs.pushReceiptJob({ userId: "u", ticketId: "t", tokenDigest: "d" } as any, later),
    jobs.pushReceiptJob({ userId: "u", ticketId: "t", tokenDigest: "d" } as any, later),
  ];
  const mark = await highWater();
  await system.$transaction(async (tx) => publisher.enqueueManyIn(tx as any, tsBatch));
  const tsRows = (await newRows(mark)).map((row) => normalizeRow(row, true));
  await removeRowsAfter(mark);
  const mark2 = await highWater();
  await go({ op: "enqueueMany", cases: batch });
  const goRows = (await newRows(mark2)).map((row) => normalizeRow(row, true));
  await removeRowsAfter(mark2);
  assert.deepEqual(goRows, tsRows, "enqueueManyIn rows, in insertion order");
  assert.ok(tsRows.length >= 4);
  pass(`A2 enqueueManyIn: ${goRows.length} rows from a batch with duplicate keys equal, in order`);
}

// ================================================================ B: consumer differential
const jobsOf = async (task: string) => {
  const result = await pool.query(`select ${rowColumns}, extract(epoch from j.run_at - now()) as in_s from ${rowFrom} where t.identifier = $1 order by j.id`, [task]);
  return result.rows as Array<Row & { in_s: number }>;
};
async function addRaw(task: string, payload: unknown, options: { priority?: number; queue?: string; maxAttempts?: number; runAtSeconds?: number } = {}) {
  await pool.query(
    `select graphile_worker.add_job($1::text, $2::json, queue_name => $3::text, run_at => now() + make_interval(secs => $4::float8), max_attempts => $5::int, priority => $6::int)`,
    [task, JSON.stringify(payload), options.queue ?? null, options.runAtSeconds ?? 0, options.maxAttempts ?? null, options.priority ?? null],
  );
}
async function dropTask(task: string) {
  await pool.query("delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)", [task]);
}

/** graphile-worker's own consumer, scripted like the Go driver's `consume`. */
async function consumeTs(task: string, forMs: number, concurrency: number) {
  const calls: number[] = [];
  const spans: Array<{ n: number; start: number; end: number }> = [];
  const runner = await graphileWorker.run({
    pgPool: pool as any,
    concurrency,
    pollInterval: 50,
    noHandleSignals: true,
    taskList: {
      [task]: async (payload: any) => {
        const start = Date.now();
        calls.push(payload.n ?? 0);
        if (payload.sleepMs) await sleep(payload.sleepMs);
        spans.push({ n: payload.n ?? 0, start, end: Date.now() });
        if (payload.mode === "fail") throw new Error("boom");
      },
    },
  });
  await sleep(forMs);
  await runner.stop();
  return { calls, spans };
}
const consumeGo = async (task: string, forMs: number, concurrency: number) => {
  const back = await go({ op: "consume", task, forMs, concurrency });
  return { calls: (back.calls ?? []) as number[], spans: (back.spans ?? []) as Array<{ n: number; start: number; end: number }> };
};

function stateOf(row: Row & { in_s: number }) {
  return { attempts: row.attempts, maxAttempts: row.max_attempts, lastError: row.last_error, locked: row.locked_by !== null, key: row.key };
}

async function consumerDifferential() {
  const sides = [
    { side: "ts", task: `wq1.ts.${tag}`, consume: consumeTs },
    { side: "go", task: `wq1.go.${tag}`, consume: consumeGo },
  ] as const;

  // B1: claim order is priority, then run_at, then id; every job is completed and deleted.
  const orders: number[][] = [];
  for (const { task, consume } of sides) {
    await dropTask(task);
    await addRaw(task, { n: 1 }, { priority: 5 });
    await addRaw(task, { n: 2 }, { priority: 0 });
    await addRaw(task, { n: 3 }, { priority: 5, runAtSeconds: -5 });
    await addRaw(task, { n: 4 }, { priority: -3 });
    await addRaw(task, { n: 5 }, { priority: 0 });
    await addRaw(task, { n: 6 }, { priority: 0, runAtSeconds: 3600 });
    await consume(task, 800, 1).then((outcome) => orders.push(outcome.calls));
    const left = await jobsOf(task);
    assert.deepEqual(left.map((row) => (row.payload ? JSON.parse(row.payload).n : 0)), [6], `${task}: only the future job is left`);
    assert.equal(left[0].attempts, 0);
    await dropTask(task);
  }
  assert.deepEqual(orders[1], orders[0], "claim order");
  assert.deepEqual(orders[0], [4, 2, 5, 3, 1], "priority ascending, then run_at, then id");
  pass(`B1 claim order equal (${orders[0].join(",")}); completed jobs deleted, the future job untouched`);

  // B2: fail, back off, retry until exhausted; then never claimed again.
  const trails: unknown[][] = [[], []];
  for (const [index, { task, consume }] of sides.entries()) {
    await dropTask(task);
    await addRaw(task, { n: 1, mode: "fail" }, { maxAttempts: 3 });
    for (let round = 1; round <= 4; round++) {
      const outcome = await consume(task, 500, 1);
      const [row] = await jobsOf(task);
      trails[index].push({ round, ran: outcome.calls.length, ...stateOf(row), backoffS: Math.round(Number(row.in_s)) });
      // Make the next round due without waiting for the backoff.
      await pool.query("update graphile_worker._private_jobs set run_at = now() where task_id in (select id from graphile_worker._private_tasks where identifier = $1)", [task]);
    }
    await dropTask(task);
  }
  assert.deepEqual(trails[1], trails[0], "retry trail");
  assert.deepEqual(
    (trails[0] as any[]).map((entry) => [entry.ran, entry.attempts, entry.lastError]),
    [[1, 1, "boom"], [1, 2, "boom"], [1, 3, "boom"], [0, 3, "boom"]],
    "three tries, then the exhausted job is left alone",
  );
  pass("B2 failure trail equal: attempts 1..3, last_error, unlocked, then exhausted jobs are never claimed again");

  // B2b: the delay after a failure is exp(least(attempts, 10)) seconds.
  const delays: number[][] = [[], []];
  for (const [index, { task, consume }] of sides.entries()) {
    await dropTask(task);
    await addRaw(task, { n: 1, mode: "fail" }, { maxAttempts: 25 });
    for (const attempt of [1, 2, 3]) {
      await consume(task, 400, 1);
      const [row] = await jobsOf(task);
      delays[index].push(Number(row.in_s));
      assert.equal(row.attempts, attempt);
      await pool.query("update graphile_worker._private_jobs set run_at = now() where task_id in (select id from graphile_worker._private_tasks where identifier = $1)", [task]);
    }
    await dropTask(task);
  }
  // in_s is read a moment after the failure, so it sits just under exp(attempts).
  for (const side of [0, 1]) {
    delays[side].forEach((seconds, index) => {
      const expected = Math.exp(index + 1);
      assert.ok(seconds <= expected && seconds >= expected - 1.5, `${sides[side].side}: backoff ${seconds}s after attempt ${index + 1}, want about ${expected.toFixed(2)}s`);
    });
  }
  pass(`B2b backoff equals exp(attempts) on both sides: ts ${delays[0].map((d) => d.toFixed(1)).join(", ")}s, go ${delays[1].map((d) => d.toFixed(1)).join(", ")}s`);

  // B3: jobs of one named queue run one at a time, in order, even with spare concurrency.
  const serial: Array<{ order: number[]; overlap: boolean }> = [];
  for (const { task, consume } of sides) {
    await dropTask(task);
    for (const n of [1, 2, 3]) await addRaw(task, { n, sleepMs: 150 }, { queue: `q-${task}` });
    const outcome = await consume(task, 1500, 3);
    const ordered = [...outcome.spans].sort((a, b) => a.start - b.start);
    const overlap = ordered.some((span, index) => index > 0 && span.start < ordered[index - 1].end);
    serial.push({ order: ordered.map((span) => span.n), overlap });
    await dropTask(task);
    await pool.query("delete from graphile_worker._private_job_queues where queue_name = $1", [`q-${task}`]);
  }
  assert.deepEqual(serial[0], { order: [1, 2, 3], overlap: false });
  assert.deepEqual(serial[1], serial[0], "named queue is serial on both sides");
  pass("B3 a named queue runs one job at a time, in order, on both sides");

  // B4: unkeyed jobs of an unowned task are left alone by both.
  const foreign = `wq1.foreign.${tag}`;
  await dropTask(foreign);
  await addRaw(foreign, { n: 1 });
  await consumeTs(`wq1.ts.${tag}`, 300, 1);
  await consumeGo(`wq1.go.${tag}`, 300, 1);
  assert.equal((await jobsOf(foreign)).length, 1);
  await dropTask(foreign);
  pass("B4 a job of a task neither side lists stays untouched");
}

// ================================================================ D: P2 partition
async function partition() {
  const owned = "run.forget-secrets";
  const other = `wq1.p2.${tag}`;
  const count = 24;
  // Leftovers of an aborted earlier run in the fixture would be claimed too.
  await dropTask(owned);
  await dropTask(other);
  for (let n = 1; n <= count; n++) {
    await addRaw(owned, { runId: `no-such-run-${tag}-${n}` });
    await addRaw(other, { n });
  }
  const tsRan: number[] = [];
  const tsDoubles: string[] = [];
  // The P2 filter: the TypeScript task list is the full list minus the owned task.
  const fullList: Record<string, (payload: any) => Promise<void>> = {
    [other]: async (payload) => void tsRan.push(payload.n),
    [owned]: async (payload) => void tsDoubles.push(payload.runId),
  };
  const filtered = Object.fromEntries(Object.entries(fullList).filter(([name]) => name !== owned));
  const runner = await graphileWorker.run({ pgPool: pool as any, concurrency: 4, pollInterval: 50, noHandleSignals: true, taskList: filtered });
  const goSide = go({ op: "consume", task: owned, real: true, forMs: 1500, concurrency: 4 });
  const goBack = await goSide;
  await runner.stop();
  assert.equal(tsDoubles.length, 0, "the TypeScript side never ran an owned job");
  assert.equal(goBack.executed, count, "Go ran every owned job once");
  assert.deepEqual([...tsRan].sort((a, b) => a - b), Array.from({ length: count }, (_, index) => index + 1), "TypeScript ran every other job once");
  assert.equal((await jobsOf(owned)).length, 0);
  assert.equal((await jobsOf(other)).length, 0);
  pass(`D P2 partition: Go ran ${goBack.executed}/${count} run.forget-secrets, TypeScript ran ${tsRan.length}/${count} others, no job ran on both sides`);
}

// ================================================================ C: handler differential
const fanout = new PostgresRealtimeFanout({ connectionString: DATABASE_URL, publisher: pool });
const threadEvents = createThreadEvents(prisma, fanout);
const listener = await pool.connect();
let frames: Array<{ topic: string; payload: string }> = [];
listener.on("notification", (notification: any) => {
  if (!notification.payload) return;
  const outer = JSON.parse(notification.payload);
  frames.push({ topic: outer.topic, payload: outer.payload });
});
await listener.query("LISTEN rakazo_events");
async function settleFrames() {
  let seen = frames.length;
  let quietSince = Date.now();
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    await sleep(50);
    if (frames.length !== seen) {
      seen = frames.length;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= 250) return;
  }
}

interface Scenario {
  name: string;
  status?: string;
  /** How long before `now` the run was last updated. */
  idleMs: number;
  secrets?: string[];
  notify?: boolean;
  group?: boolean;
  attempt?: boolean;
  sibling?: boolean;
  steering?: boolean;
  push?: boolean;
  expireAfterMs?: number;
  /** Go declines this scenario and hands the job back; the TypeScript side does the work. */
  goDeclines?: string;
}
const DAY = 86_400_000;
const scenarios: Scenario[] = [
  { name: "not due is requeued", idleMs: DAY / 2, secrets: ["run-secret:"] },
  { name: "due without own secrets does nothing", idleMs: 2 * DAY, secrets: [] },
  { name: "not waiting_input does nothing", status: "running", idleMs: 2 * DAY, secrets: ["run-secret:"] },
  { name: "due with run secret, notices off", idleMs: 2 * DAY, secrets: ["run-secret:"], notify: false, attempt: true },
  { name: "due with run login, notice on", idleMs: 2 * DAY, secrets: ["run-login:"], notify: true, attempt: true },
  { name: "due with a code, group thread, notice on", idleMs: 2 * DAY, secrets: ["run-code:"], notify: true, group: true },
  { name: "due, sibling run keeps the task", idleMs: 2 * DAY, secrets: ["run-secret:"], notify: true, sibling: true },
  { name: "short expiry window from env", idleMs: 5 * 60_000, secrets: ["run-secret:"], notify: false, expireAfterMs: 60_000 },
  { name: "another run's secret is not this run's", idleMs: 2 * DAY, secrets: ["other"], notify: true },
  { name: "steering: Go declines", idleMs: 2 * DAY, secrets: ["run-secret:"], steering: true, notify: false, goDeclines: "steering" },
  { name: "push registrations: Go declines", idleMs: 2 * DAY, secrets: ["run-secret:"], notify: true, push: true, goDeclines: "push" },
];

interface Ids {
  tag: string;
  user: string;
  other: string;
  org: string;
  space: string;
  bot: string;
  thread: string;
  task: string;
  run: string;
}
const q = (sql: string, ...params: unknown[]) => system.$queryRawUnsafe<any[]>(sql, ...params);
const x = (sql: string, ...params: unknown[]) => system.$executeRawUnsafe(sql, ...params);

async function seed(side: string, index: number, scenario: Scenario, updatedAt: Date): Promise<Ids> {
  const t = `${side}${index}-${tag}`;
  const ids: Ids = {
    tag: t, user: `u-${t}`, other: `u2-${t}`, org: `org-${t}`, space: `sp-${t}`, bot: `bot-${t}`,
    thread: `th-${t}`, task: `tk-${t}`, run: `run-${t}`,
  };
  await x(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Worker User', $2, true, now(), now())`, ids.user, `${ids.user}@example.test`);
  await x(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Other User', $2, true, now(), now())`, ids.other, `${ids.other}@example.test`);
  await x(`INSERT INTO organization (id, name, slug, "createdAt") VALUES ($1, 'Worker Org', $1, now())`, ids.org);
  await x(`INSERT INTO spaces (id, "organizationId", name, "isDefault", "createdAt") VALUES ($1, $2, 'Worker Space', true, now())`, ids.space, ids.org);
  await x(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', now())`, `m1-${t}`, ids.org, ids.user);
  await x(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', now())`, `m2-${t}`, ids.org, ids.other);
  await x(`INSERT INTO bots (id, "spaceId", "userId", name, color, "notifyOnFinish", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'Worker Bot', 'blue', $4, now(), now())`, ids.bot, ids.space, ids.user, scenario.notify ?? false);
  if (scenario.group) {
    await x(`INSERT INTO chat_groups (id, "spaceId", "userId", name, "createdAt", "updatedAt") VALUES ($1, $2, $3, 'Group', now(), now())`, `grp-${t}`, ids.space, ids.user);
  }
  await x(
    `INSERT INTO threads (id, "spaceId", "userId", "botId", "groupId", "nextMessageSeq", "nextEventSeq", "createdAt") VALUES ($1, $2, $3, $4, $5, 1, 1, now())`,
    ids.thread, ids.space, ids.user, scenario.group ? null : ids.bot, scenario.group ? `grp-${t}` : null,
  );
  await x(`INSERT INTO tasks (id, "spaceId", "botId", "threadId", "userId", prompt, status, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, 'ask me', 'running', now(), $6)`, ids.task, ids.space, ids.bot, ids.thread, ids.user, updatedAt);
  const insertRun = (runId: string, status: string) =>
    x(`INSERT INTO runs (id, "spaceId", "botId", "threadId", "taskId", "userId", status, trigger, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, 'user', $8, $8)`, runId, ids.space, ids.bot, ids.thread, ids.task, ids.user, status, updatedAt);
  await insertRun(ids.run, scenario.status ?? "waiting_input");
  if (scenario.sibling) await insertRun(`${ids.run}-sib`, "queued");
  if (scenario.attempt) {
    await x(`INSERT INTO attempts (id, "runId", fence, status, "startedAt") VALUES ($1, $2, 1, 'waiting_input', $3)`, `at-${t}`, ids.run, updatedAt);
  }
  for (const [n, kind] of (scenario.secrets ?? []).entries()) {
    const resolved = kind === "other" ? `run-secret:${ids.run}-other` : kind === "run-login:" ? `${kind}${ids.run}:site` : `${kind}${ids.run}`;
    await x(`INSERT INTO secrets (id, "userId", "spaceId", kind, ciphertext, "createdAt") VALUES ($1, $2, $3, $4, 'plain', now())`, `sec${n}-${t}`, ids.user, ids.space, resolved);
  }
  if (scenario.steering) {
    await x(`INSERT INTO messages (id, "threadId", seq, role, blocks, "createdAt") VALUES ($1, $2, 0, 'user', '[]'::jsonb, now())`, `msg-st-${t}`, ids.thread);
    await x(`INSERT INTO steering_messages (id, "messageId", "botId", "userId", "createdAt") VALUES ($1, $2, $3, $4, now())`, `st-${t}`, `msg-st-${t}`, ids.bot, ids.user);
  }
  if (scenario.push) {
    await x(`INSERT INTO push_registrations ("userId", "tokenDigest", "sessionId", ciphertext, "updatedAt") VALUES ($1, $2, 'sess', 'x', now())`, ids.user, `dg-${t}`);
  }
  await x(`DELETE FROM graphile_worker._private_jobs WHERE key = $1`, `run.forget-secrets:${ids.run}`);
  return ids;
}

/** Everything the handler may have changed, with this side's ids replaced by tokens. */
async function snapshot(ids: Ids) {
  const [run] = await q(`SELECT status, error, "completedAt" IS NOT NULL AS completed, "leaseOwner" IS NOT NULL AS leased FROM runs WHERE id = $1`, ids.run);
  const siblings = await q(`SELECT status FROM runs WHERE "taskId" = $1 AND id <> $2 ORDER BY id`, ids.task, ids.run);
  const [task] = await q(`SELECT status FROM tasks WHERE id = $1`, ids.task);
  const attempts = await q(`SELECT status, error FROM attempts WHERE "runId" = $1 ORDER BY fence`, ids.run);
  const secrets = await q(`SELECT kind FROM secrets WHERE "spaceId" = $1 ORDER BY kind`, ids.space);
  const [thread] = await q(`SELECT "nextMessageSeq", "nextEventSeq" FROM threads WHERE id = $1`, ids.thread);
  const messages = await q(`SELECT seq, role, blocks::text AS blocks, "clientNonce", "botId", "searchTokens" FROM messages WHERE "threadId" = $1 ORDER BY seq`, ids.thread);
  const reads = await q(`SELECT "userId", "unreadCount", "lastReadSeq" FROM thread_reads WHERE "threadId" = $1 ORDER BY "userId"`, ids.thread).catch(() => []);
  const events = await q(`SELECT seq, type, payload::text AS payload, "botId", "runId" FROM events WHERE "threadId" = $1 ORDER BY seq`, ids.thread);
  const queued = await q(`SELECT t.identifier AS task_identifier, j.key, j.payload::text AS payload, j.run_at, j.max_attempts, j.attempts FROM ${rowFrom} WHERE j.key = $1`, `run.forget-secrets:${ids.run}`);
  const steering = await q(`SELECT count(*)::int AS n FROM steering_messages WHERE "botId" = $1 AND "runId" IS NOT NULL`, ids.bot).catch(() => [{ n: 0 }]);
  const leases = await q(`SELECT count(*)::int AS n FROM computer_leases WHERE "botId" = $1`, ids.bot).catch(() => [{ n: 0 }]);
  return { run, siblings, task, attempts, secrets, thread, messages, reads, events, queued, steering, leases };
}

/** Replace this side's ids by tokens through the whole structure and drop what is random by design. */
function tokenize(value: unknown, ids: Ids): unknown {
  const replacements: Array<[string, string]> = [
    [ids.tag, "<T>"],
  ];
  const text = JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? Number(item) : item instanceof Date ? "<date>" : item));
  let replaced = text;
  for (const [from, to] of replacements) replaced = replaced.split(from).join(to);
  const parsed = JSON.parse(replaced);
  scrub(parsed);
  return canonical(parsed);
}
function scrub(node: any) {
  if (Array.isArray(node)) return node.forEach(scrub);
  if (!node || typeof node !== "object") return;
  // Ids minted at run time differ between the sides by design.
  for (const key of Object.keys(node)) {
    if (key === "messageId" || key === "id" || key === "eventId") node[key] = "<generated>";
    else if (key === "__rakazoLog") node[key] = "<log>";
    else if (key === "payload" && typeof node[key] === "string") {
      try {
        const inner = JSON.parse(node[key]);
        scrub(inner);
        node[key] = canonical(inner);
      } catch {
        // plain text payload
      }
    } else if (key === "blocks" && typeof node[key] === "string") {
      const inner = JSON.parse(node[key]);
      scrub(inner);
      node[key] = inner;
    } else scrub(node[key]);
  }
}

async function dropScene(ids: Ids) {
  await x(`DELETE FROM graphile_worker._private_jobs WHERE key = $1`, `run.forget-secrets:${ids.run}`);
  await x(`DELETE FROM spaces WHERE id = $1`, ids.space);
  await x(`DELETE FROM "user" WHERE id = ANY($1::text[])`, [ids.user, ids.other]);
  await x(`DELETE FROM organization WHERE id = $1`, ids.org);
}

async function handlerDifferential() {
  const nowMs = Date.now();
  const frameShape = (ids: Ids) =>
    frames
      .map((frame) => `${frame.topic}\u0000${frame.payload}`)
      .map((line) => line.split(ids.tag).join("<T>"))
      .map((line) => line.replace(/"(messageId|id|eventId)":"[^"]*"/g, '"$1":"<generated>"'))
      .sort();
  let compared = 0;
  let declined = 0;
  let acted = 0;
  let framesSeen = 0;
  for (const [index, scenario] of scenarios.entries()) {
    const updatedAt = new Date(nowMs - scenario.idleMs);
    const expireAfter = scenario.expireAfterMs ?? DAY;
    process.env.STUCK_WORK_EXPIRE_AFTER_MS = String(expireAfter);

    const tsIds = await seed("ts", index, scenario, updatedAt);
    const goIds = await seed("go", index, scenario, updatedAt);
    const before = tokenize(await snapshot(goIds), goIds);

    await settleFrames();
    frames = [];
    await runAsTenant({ spaceId: tsIds.space, userId: tsIds.user }, () =>
      expireRunSecrets(
        { prisma, jobs: publisher, events: threadEvents, now: new Date(nowMs) } as any,
        tsIds.run,
      ),
    );
    await settleFrames();
    const tsFrames = frameShape(tsIds);
    const tsState = tokenize(await snapshot(tsIds), tsIds);

    frames = [];
    const goBack = await go({ op: "forget", runId: goIds.run, now: new Date(nowMs).toISOString(), expireAfterMs: expireAfter });
    await settleFrames();
    const goFrames = frameShape(goIds);
    const goState = tokenize(await snapshot(goIds), goIds);

    if (scenario.goDeclines) {
      assert.match(goBack.returned ?? "", new RegExp(scenario.goDeclines, "i"), `${scenario.name}: Go hands the job back`);
      assert.deepEqual(goState, before, `${scenario.name}: a declined job writes nothing`);
      assert.deepEqual(goFrames, [], `${scenario.name}: a declined job publishes nothing`);
      assert.notDeepEqual(tsState, before, `${scenario.name}: TypeScript does act (the work Go has not ported)`);
      declined++;
    } else {
      assert.equal(goBack.returned ?? "", "", `${scenario.name}: Go does not decline`);
      assert.deepEqual(goState, tsState, `${scenario.name}: database state`);
      assert.deepEqual(goFrames, tsFrames, `${scenario.name}: rakazo_events frames`);
      compared++;
      framesSeen += goFrames.length;
      if (JSON.stringify(goState) !== JSON.stringify(before)) acted++;
    }
    await dropScene(tsIds);
    await dropScene(goIds);
  }
  assert.ok(acted >= 5, `at least five scenarios must change the database (${acted}); otherwise equality proves nothing`);
  assert.ok(framesSeen >= 6, `the scenarios publish frames (${framesSeen})`);
  pass(`C handler differential: ${compared} scenarios leave an identical database and identical frames (${acted} change state, ${framesSeen} frames compared); ${declined} are handed back by Go before any write`);
}

// ================================================================ run
try {
  await publisherParity();
  await consumerDifferential();
  await partition();
  await handlerDifferential();
  console.log(`\nWQ1 PROOF OK: ${results.length} checks`);
} finally {
  listener.release();
  child.kill();
  await prisma.$disconnect();
  await pool.end();
}
