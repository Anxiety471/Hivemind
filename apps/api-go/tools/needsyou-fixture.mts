/**
 * Emits the oracle the Go needs-you write path (`internal/needsyou`) is tested against. TypeScript
 * is the oracle for two things:
 *
 * - `textMentionsUser` (user-mention.ts) over a corpus that probes where a hand port differs from
 *   the JavaScript regular expressions: ASCII-only case folding (U+017F, U+212A), ECMAScript
 *   whitespace (NBSP, U+FEFF yes; U+0085 no), word boundaries around `_` and digits, and the
 *   optional `@`;
 * - `syncNeedsYouBackup` (needs-you-backup.ts) over ticket rows: what it asks the job publisher to
 *   enqueue (name, payload, availableAt as an offset from the write, key, attempts) or cancel.
 *   GraphileJobPublisher.enqueueIn (wakeup.ts) passes exactly those fields to graphile's add_job.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/needsyou-fixture.mts \
 *     > apps/api-go/internal/needsyou/testdata/needsyou-oracle.json
 */
import { syncNeedsYouBackup } from "../../../packages/adapters/src/tasks/needs-you-backup.ts";
import { isNeedsYouCandidate } from "../../../packages/adapters/src/tasks/needs-you-rule.ts";
import { textMentionsUser } from "../../../packages/adapters/src/tasks/user-mention.ts";

const NOW = 1_800_000_000_000;
Date.now = () => NOW;

const mentionCorpus = [
  "",
  "   ",
  "@me",
  "@ME",
  "@User",
  "@owner",
  "@you",
  "@you.",
  "@me,",
  "@me_",
  "@me1",
  "@meow",
  "@users",
  "@youth",
  "x@me",
  "_@me",
  "1@me",
  "-@me",
  "(@me)",
  "\u00e9@me",
  "@@me",
  "@ me",
  "hello @me please",
  "email a@me.com",
  "@u\u017fer",
  "@\u212aey",
  "@owner\u00e9",
  "@me\u00e9",
  "blocked on me",
  "blocked on you",
  "Blocked on User",
  "waiting on @owner",
  "WAITING ON @YOU",
  "waiting  on   you",
  "waiting\u00a0on\u00a0you",
  "waiting\u2003on\u3000you",
  "waiting\ufeffon you",
  "waiting\u0085on you",
  "waiting\u200bon you",
  "waiting\non\nme",
  "blockedon me",
  "xblocked on me",
  "_blocked on me",
  "1blocked on me",
  "-blocked on me",
  "\u00e9blocked on me",
  "blocked on meow",
  "blocked on me_",
  "blocked on me.",
  "blocked on @@me",
  "blocked on @",
  "blocked on",
  "blocked on user\u00e9",
  "bl\u212aocked on me",
  "wa\u017fiting on me",
  "waiting on \u017fuser",
  "Waiting on you!",
  "unblocked on me",
  "he is waiting on you",
  "waiting on yourself",
  "waiting on me\u2028",
  "\ud83d\ude00@me",
  "\ud83d\ude00blocked on me",
  "blocked on \ud83d\ude00me",
  "no mention here",
];

const candidateRows: Array<{
  name: string;
  status: string;
  title: string;
  description: string | null;
  decision: unknown;
}> = [];
const pending = {
  question: "Ship it?",
  options: [
    { id: "choice-1", label: "Yes", recommended: true },
    { id: "choice-2", label: "No" },
    { id: "choice-3", label: "Later" },
  ],
};
const answered = { ...pending, answer: "Yes", answeredAt: "2026-11-30T00:00:00.000Z" };
for (const status of ["todo", "doing", "blocked", "review", "done", "closed", "bogus"]) {
  for (const [label, title, description, decision] of [
    ["plain", "Plain", null, null],
    ["title-mention", "Needs @me", null, null],
    ["description-mention", "Plain", "blocked on you", null],
    ["pending", "Plain", null, pending],
    ["answered", "Plain", null, answered],
    ["answered-mention", "Plain @user", "x", answered],
    ["unreadable-decision", "Plain", null, { question: 3 }],
  ] as const) {
    candidateRows.push({ name: `${status}-${label}`, status, title, description, decision });
  }
}

type Op =
  | {
      op: "enqueue";
      name: string;
      payload: unknown;
      availableAtOffsetMs: number | null;
      replaceKey: string | null;
      maxAttempts: number | null;
      queueName: string | null;
    }
  | { op: "cancel"; key: string };

const candidates = [];
for (const row of candidateRows) {
  const ops: Op[] = [];
  const jobs = {
    async enqueueIn(_tx: unknown, job: any) {
      ops.push({
        op: "enqueue",
        name: job.name,
        payload: job.payload,
        availableAtOffsetMs: job.availableAt ? job.availableAt.getTime() - NOW : null,
        replaceKey: job.replaceKey ?? null,
        maxAttempts: job.maxAttempts ?? null,
        queueName: job.queueName ?? null,
      });
    },
    async cancelIn(_tx: unknown, key: string) {
      ops.push({ op: "cancel", key });
    },
  };
  await syncNeedsYouBackup(
    jobs as never,
    {} as never,
    {
      id: "ticket-1",
      spaceId: "space-1",
      status: row.status,
      title: row.title,
      description: row.description,
      decision: row.decision as never,
    },
  );
  candidates.push({ ...row, ops });
}

const mentions = mentionCorpus.map((text) => ({ text, want: textMentionsUser(text) }));
// The rule composes the same function; one direct row proves the rule agrees with the backup.
for (const row of candidates) {
  const want = row.ops[0]?.op === "enqueue";
  const rule = isNeedsYouCandidate({
    status: row.status,
    title: row.title,
    description: row.description,
    pendingDecision:
      row.decision != null && typeof row.decision === "object" && "answer" in (row.decision as object)
        ? false
        : row.name.endsWith("-pending"),
  });
  if (row.name.endsWith("-pending") || row.name.endsWith("-plain")) {
    if (rule !== want) throw new Error(`rule and backup disagree on ${row.name}`);
  }
}

process.stdout.write(`${JSON.stringify({ now: NOW, mentions, candidates }, null, 1)}\n`);
