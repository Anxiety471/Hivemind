/**
 * The contract harness's case shape, shared by the runner (apps/api-go/tools/contract.mts) and
 * the lane fixtures that live beside the adapters they exercise. Types only: nothing here runs.
 */
import type { AssertionError } from "node:assert";

export type Seeded = {
  userId: string;
  orgId: string;
  spaces: [string, string, string];
  skillId: string;
  skillName: string;
  serverId: string;
  serverSlug: string;
  installId: string;
  sessionToken: string;
  cookie: string;
  activeSpace?: number;
  /** Send a space header that names no membership, as a stale browser tab would. */
  staleSpace?: boolean;
};

/** The parts of one side's result that a retry predicate may inspect. */
export type SideOutcome = { status: number; body?: any };

export type Case = {
  name: string;
  procedure: string;
  input: unknown;
  /** Extra fixture state for this case. */
  seed?: (seeded: Seeded) => Promise<void>;
  /** Send the request without a session cookie. */
  anonymous?: boolean;
  /**
   * A plain HTTP route rather than an /rpc procedure (`procedure` is `files.upload`, `input` an
   * UploadInput): the Go side answers it without any route entry and never logs a served_by line,
   * so the case proves it was not proxied with `declines: false` instead.
   */
  http?: boolean;
  /**
   * Send `x-rakazo-space-id` naming a space the user is not a member of. The TypeScript /rpc
   * middleware resolves membership through actorFromMembership, which turns the IsolationError
   * into a null actor (apps/api/src/app.ts:1339-1347), so the request still dispatches; this
   * flag pins that a public procedure answers as it does without the header.
   */
  staleSpace?: boolean;
  /** Call repeatedly, feeding each nextCursor back in, and compare every page. */
  paginate?: boolean;
  /** Active Space for the call: an index into the case's three Spaces (default 0). */
  space?: 0 | 1 | 2;
  /** Reads TypeScript makes afterwards, as the web app does; they must read the same state either way. */
  after?: Array<{ procedure: string; input: unknown }>;
  /** The API sets no order on the list (Prisma's findMany without orderBy): compare it by id. */
  unordered?: boolean;
  /**
   * A string result whose concatenated parts have no order either (memory.exportMarkdown joins
   * rows with no ORDER BY): compare the parts as a set, split at the `\n\n# ` boundary.
   */
  unorderedSections?: boolean;
  /** Runs only with CONTRACT_EMAIL=1 (email delivery configured on both sides); otherwise only without it. */
  email?: boolean;
  /** Runs only with CONTRACT_BILLING=1 (the billing emulator on both sides, so model credits are on). */
  billing?: boolean;
  /** Runs only with CONTRACT_SLACK=1 (Slack workspace installs configured on both sides). */
  slack?: boolean;
  /** Runs only with CONTRACT_ME_ENV=1 (pi runtime, docker computers, stdio MCP, a deployment model key on both sides). */
  meEnv?: boolean;
  /**
   * Runs only with CONTRACT_W_VARIANT set to this (objectStorage, composio or pipedream: the
   * deployment has that outside service configured on both sides); a case without it runs only
   * without a variant.
   */
  wVariant?: "objectStorage" | "composio" | "pipedream";
  /**
   * Runs only with CONTRACT_X_VARIANT set to this (the environment names that Auto Review
   * checker and deployment model on both sides); a case without it runs only without a variant.
   */
  xVariant?: "key" | "scripted" | "override" | "local" | "host";
  /** Signs the seeded user in as CONTRACT_ADMIN_EMAIL, for admin-only procedures. */
  admin?: boolean;
  /**
   * Pause between the two sides' windows so a TypeScript background job's Space changes (the
   * in-process wakeup queue may finish a restored routine seconds after the response; the Go
   * side only enqueues its job and nothing executes it here) land in neither window.
   */
  gapMs?: number;
  /**
   * Wait this long after each side's response before the quiet-loop snapshot, for a case whose
   * asynchronous effects legitimately publish late on both sides (the routine-resume restore
   * cases). Gives each side's roster/Space publishes time to land in its own window instead of
   * racing the next side's capture.
   */
  settleMs?: number;
  /**
   * Re-run this case (both sides, fresh seeds) when the comparison mismatches, up to this many
   * extra attempts. Only for a state one side answers nondeterministically; `retryReason` must
   * name that nondeterminism, `retryWhen` must name the exact failure signature, and the runner
   * prints every retry as `RETRY <name>`.
   */
  retries?: number;
  /** Why this case may be retried. Required whenever `retries` is set. */
  retryReason?: string;
  /**
   * The only failure this case may re-run on, called with the failed comparison (always an
   * AssertionError), the TypeScript result and the Go result. A comparison the predicate rejects,
   * and any check or transport error, fails on the first attempt — so a deterministic regression
   * cannot be absorbed by a lucky counterpart that happens to match once.
   */
  retryWhen?: (error: AssertionError, ts: SideOutcome, go: SideOutcome) => boolean;
  /**
   * Skip the realtime-signal comparison: a procedure that creates a board or ticket with a
   * database-generated id publishes a frame whose payload necessarily names different ids on
   * the two sides, while the response body is comparable through normalize().
   */
  ignoreSignals?: boolean;
  /**
   * The ticket write leaves a Needs-you candidate. TypeScript triages it in this process and its
   * triage publishes one more board change after the verdict; Go only queues the worker's
   * ticket.needs-you-triage job and nothing here runs it, so that one trailing board signal has no
   * Go counterpart. Every other signal must still match, and the verdict itself is compared by the
   * lane's job-row cases (contract-tk-needsyou.mts).
   */
  triageSignal?: boolean;
  /**
   * For a procedure that may decline: true when Go must hand the request to TypeScript (the upstream
   * bridge sees it), false when Go must answer it itself. Unset skips the check.
   */
  declines?: boolean;
  /** Compare the secret-store-change announcements each side published during the call. */
  secretAnnouncements?: boolean;
  /** Run this many identical calls concurrently; results are compared as a sorted list of status/body. */
  concurrent?: number;
  /** Extra evidence checked immediately after each side's request, before the next seed resets rows. */
  check?: (context: {
    seeded: Seeded;
    result: { status: number; headers: unknown; body: any; notifications?: unknown[] };
    side: "ts" | "go";
    gatewayLog: string;
  }) => void | Promise<void>;
};
