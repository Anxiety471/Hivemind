/**
 * Lane T: commitChecks.list — the checks of the commits and pull request heads a thread links to.
 *
 * The procedure is routed `go` below (a case whose procedure is not routed silently compares
 * TypeScript with TypeScript) and the harness asserts the exact `served_by:go` count per case. The
 * two tables are written only by the webhook, so every case seeds rows straight into them; both
 * sides read the same fixture.
 *
 * The input schema is proven byte for byte against zod by `commitchecks_test.go` over a corpus; the
 * cases here put the interesting inputs on the wire (JS `\s` in a repository, UTF-16 lengths, the
 * 50/51 target caps, integer bounds) beside the rows the answers depend on: name ordering in the
 * database's collation, states outside the enum, stored values the output schema refuses, rows of
 * another Space or another organization, a pull request without a head.
 */
import type { Case, Seeded } from "../../../packages/adapters/src/contracts/harness-types.js";
import { RawJSON } from "./contract-q-leftovers.mts";

type System = any;

/** Route entries for the Lane T procedure; contract.mts spreads them into the route table. */
export const T_COMMIT_CHECKS_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "commitChecks.list": { mode: "go", readOnly: true },
};

const REPO = "host.example/acme/app";
const SHA = "abcdef0123456789abcdef0123456789abcdef01";
const SHA2 = "1234567890abcdef1234567890abcdef12345678";
const BASE = Date.UTC(2026, 2, 1, 10, 0, 0);

/** A Space of the case: its own three, or one of an organization the caller does not belong to. */
type Where = 0 | 1 | 2 | "foreign";

type CheckSeed = {
  space?: Where;
  repository?: string;
  sha?: string;
  name: string;
  state?: string;
  runId?: number;
  url?: string | null;
  startedAt?: number | null;
  completedAt?: number | null;
  /** A stored timestamp as PostgreSQL text, for a year Prisma refuses to write (a BC date). */
  rawStartedAt?: string;
  /** The same for completedAt. */
  rawCompletedAt?: string;
};
type HeadSeed = { space?: Where; repository?: string; number: number; sha: string; updatedAt?: number };

function seedData(checks: CheckSeed[], heads: HeadSeed[] = []) {
  return async (seeded: Seeded, system: System) => {
    const spaceFor = async (where: Where | undefined): Promise<string> => {
      if (where !== "foreign") return seeded.spaces[where ?? 0];
      const spaceId = `${seeded.spaces[0]}-f`;
      if (!(await system.space.findUnique({ where: { id: spaceId } }))) {
        const orgId = `${seeded.orgId}-f`;
        if (!(await system.organization.findUnique({ where: { id: orgId } })))
          await system.organization.create({
            data: { id: orgId, name: "Foreign Org", slug: `foreign-${seeded.userId}`, createdAt: new Date() },
          });
        await system.space.create({ data: { id: spaceId, organizationId: orgId, name: "Foreign Space" } });
      }
      return spaceId;
    };
    let index = 0;
    for (const check of checks) {
      index += 1;
      await system.commitCheck.create({
        data: {
          spaceId: await spaceFor(check.space),
          repository: check.repository ?? REPO,
          headSha: check.sha ?? SHA,
          name: check.name,
          checkRunId: BigInt(check.runId ?? index),
          state: check.state ?? "passed",
          url: check.url === undefined ? null : check.url,
          startedAt: check.startedAt == null ? null : new Date(check.startedAt),
          completedAt: check.completedAt == null ? null : new Date(check.completedAt),
        },
      });
    }
    for (const check of checks.filter((entry) => entry.rawStartedAt !== undefined))
      await system.$executeRaw`UPDATE commit_checks SET "startedAt" = ${check.rawStartedAt}::timestamp
        WHERE "spaceId" = ${await spaceFor(check.space)} AND repository = ${check.repository ?? REPO}
          AND "headSha" = ${check.sha ?? SHA} AND name = ${check.name}`;
    for (const check of checks.filter((entry) => entry.rawCompletedAt !== undefined))
      await system.$executeRaw`UPDATE commit_checks SET "completedAt" = ${check.rawCompletedAt}::timestamp
        WHERE "spaceId" = ${await spaceFor(check.space)} AND repository = ${check.repository ?? REPO}
          AND "headSha" = ${check.sha ?? SHA} AND name = ${check.name}`;
    for (const head of heads)
      await system.pullRequestHead.create({
        data: {
          spaceId: await spaceFor(head.space),
          repository: head.repository ?? REPO,
          number: head.number,
          headSha: head.sha,
          updatedAt: new Date(head.updatedAt ?? BASE),
        },
      });
  };
}

export function laneTCommitChecksCases(system: System): Case[] {
  const cases: Case[] = [];
  const add = (name: string, input: unknown, extra: Partial<Case> = {}) =>
    cases.push({ name: `t-${name}`, procedure: "commitChecks.list", input, ...extra });
  const seeded = (checks: CheckSeed[], heads: HeadSeed[] = []): Partial<Case> => {
    const seed = seedData(checks, heads);
    return { seed: (ids) => seed(ids, system) };
  };
  const raw = (text: string) => new RawJSON(text);
  const commits = (...items: Array<[string, string] | { repository: string; sha: string }>) =>
    items.map((item) => (Array.isArray(item) ? { repository: item[0], sha: item[1] } : item));
  const one = (sha = SHA, repository = REPO) => ({
    commits: [{ repository, sha }],
    pullRequests: [] as unknown[],
  });
  const pull = (number: unknown, repository: unknown = REPO) => ({
    commits: [] as unknown[],
    pullRequests: [{ repository, number }],
  });

  // ---- request shape and access ------------------------------------------------
  add("no-input", undefined);
  add("null", null);
  add("empty-object", {});
  add("empty-arrays", { commits: [], pullRequests: [] });
  add("empty-arrays-extra-keys", { commits: [], pullRequests: [], other: 1 });
  add("only-commits", { commits: [] });
  add("only-pull-requests", { pullRequests: [] });
  for (const [label, text] of [
    ["array", "[]"],
    ["string", '"x"'],
    ["number", "5"],
    ["true", "true"],
    ["commits-null", '{"commits":null,"pullRequests":[]}'],
    ["commits-object", '{"commits":{},"pullRequests":[]}'],
    ["commits-string", '{"commits":"abc","pullRequests":[]}'],
    ["commits-length-object", '{"commits":{"length":3},"pullRequests":[]}'],
    ["pull-requests-string", '{"commits":[],"pullRequests":"x"}'],
    ["item-null", '{"commits":[null],"pullRequests":[null]}'],
    ["item-array", '{"commits":[[]],"pullRequests":[["a/b/c",1]]}'],
    ["item-string", '{"commits":["a/b/c"],"pullRequests":[1]}'],
    ["duplicate-key", '{"commits":[],"commits":[{"repository":"x"}],"pullRequests":[]}'],
    ["extra-item-keys", `{"commits":[{"repository":"${REPO}","sha":"${SHA}","extra":1}],"pullRequests":[{"repository":"${REPO}","number":2,"extra":[]}]}`],
    ["number-float-form", `{"commits":[],"pullRequests":[{"repository":"${REPO}","number":1.0}]}`],
    ["number-exponent-form", `{"commits":[],"pullRequests":[{"repository":"${REPO}","number":1e0}]}`],
    ["number-minus-zero", `{"commits":[],"pullRequests":[{"repository":"${REPO}","number":-0}]}`],
    ["number-infinity", `{"commits":[],"pullRequests":[{"repository":"${REPO}","number":1e400}]}`],
    ["number-negative-infinity", `{"commits":[],"pullRequests":[{"repository":"${REPO}","number":-1e400}]}`],
    ["lone-surrogate-repository", `{"commits":[{"repository":"\\ud800/b/c","sha":"${SHA}"}],"pullRequests":[{"repository":"a/\\udc00/c","number":1}]}`],
  ] as const)
    add(`body-${label}`, raw(text));
  add("anonymous", one(), { anonymous: true, ...seeded([{ name: "build" }]) });
  add("anonymous-no-input", undefined, { anonymous: true });
  add("stale-space-header", one(), { staleSpace: true, ...seeded([{ name: "build" }]) });

  // ---- repository: JS \s, slashes, UTF-16 lengths -----------------------------------
  const refused = [
    "\u00a0", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007",
    "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", "\u000b",
    "\u000c", "\t", "\n", "\r", " ",
  ];
  for (const space of refused)
    add(
      `repo-space-u${space.codePointAt(0)?.toString(16).padStart(4, "0")}`,
      one(SHA, `host.example/acme/ap${space}p`),
    );
  const accepted = ["\u0085", "\u200b", "\u180e", "\u200c", "\u2060", "\u001c", "\u001f"];
  for (const mark of accepted) {
    const repository = `host.example/acme/ap${mark}p`;
    add(
      `repo-notspace-u${mark.codePointAt(0)?.toString(16).padStart(4, "0")}`,
      one(SHA, repository),
      seeded([{ repository, name: "build" }]),
    );
  }
  add("repo-leading-space", one(SHA, " host.example/acme/app"));
  add("repo-trailing-newline", one(SHA, `${REPO}\n`));
  for (const [label, repository] of [
    ["too-few-parts", "host.example/acme"],
    ["too-many-parts", "host.example/acme/app/x"],
    ["trailing-slash", "host.example/acme/app/"],
    ["leading-slash", "/host.example/acme/app"],
    ["empty-part", "host.example//app"],
    ["min-4", "a/b/"],
    ["min-5", "a/b/c"],
    ["empty", ""],
    ["slashes", "////"],
  ] as const)
    add(`repo-${label}`, one(SHA, repository), seeded([{ repository: "a/b/c", name: "build" }]));
  const x = (count: number) => "x".repeat(count);
  for (const [label, repository] of [
    ["300", `a/b/${x(296)}`],
    ["301", `a/b/${x(297)}`],
    ["299", `a/b/${x(295)}`],
    ["accents-300", `a/b/${"é".repeat(296)}`],
    ["accents-301", `a/b/${"é".repeat(297)}`],
    ["emoji-300-units", `a/b/${"😀".repeat(148)}`],
    ["emoji-302-units", `a/b/${"😀".repeat(149)}`],
    ["emoji-600-units", `a/b/${"😀".repeat(298)}`],
    ["emoji-800-units", `a/b/${"😀".repeat(398)}`],
    ["three-parts-300", `${x(150)}/${x(100)}/${x(50)}`],
    ["three-parts-301", `${x(150)}/${x(100)}/${x(51)}`],
  ] as const)
    add(`repo-length-${label}`, one(SHA, repository), seeded([{ repository, name: "build" }]));
  for (const [label, repository] of [
    ["unicode", "héllo.example/ünï/çödé"],
    ["emoji", "😀/😀/😀"],
    ["upper-case-differs", "HOST.example/acme/app"],
  ] as const)
    add(`repo-${label}`, one(SHA, repository), seeded([{ repository, name: "build" }, { name: "lower" }]));
  add("repo-nul", one(SHA, "a/b/c\u0000"));
  add("repo-nul-seeded", one(SHA, "a/b/c\u0000"), seeded([{ repository: "a/b/c\u0000", name: "build" }]));
  add("repo-nul-in-pull", pull(1, "a\u0000/b/c"));
  add("repo-lone-surrogate", one(SHA, "\ud800/b/c"), seeded([{ repository: "\ud800/b/c", name: "build" }]));
  add("repo-lone-surrogate-pull", pull(1, "a/b/\udc00"), seeded([{ name: "x" }], [{ repository: "a/b/\udc00", number: 1, sha: SHA }]));
  add("repo-not-a-string", { commits: [{ repository: 5, sha: SHA }], pullRequests: [{ repository: ["a/b/c"], number: 1 }] });
  add("repo-missing", { commits: [{ sha: SHA }], pullRequests: [{ number: 1 }] });
  add("repo-length-object", { commits: [{ repository: { length: 7 }, sha: SHA }], pullRequests: [] });

  // ---- sha ---------------------------------------------------------------------
  for (const [label, sha] of [
    ["6", "abcdef"],
    ["7", "abcdef0"],
    ["40", SHA],
    ["64", "a".repeat(64)],
    ["65", "a".repeat(65)],
    ["upper", "ABCDEF0"],
    ["non-hex", "abcdefg"],
    ["space", "abc def0"],
    ["newline", "abcdef0\n"],
    ["unicode-digit", "abcdef\u0663"],
    ["fullwidth", "ａｂｃｄｅｆ０"],
    ["emoji", "😀".repeat(7)],
    ["nul", "abcdef0\u0000"],
    ["empty", ""],
  ] as const)
    add(`sha-${label}`, one(sha), seeded([{ sha, name: "build" }]));
  add("sha-not-a-string", { commits: [{ repository: REPO, sha: 7 }, { repository: REPO, sha: null }, { repository: REPO }], pullRequests: [] });

  // ---- pull request number -------------------------------------------------------
  const numbers: Array<[string, unknown]> = [
    ["1", 1],
    ["zero", 0],
    ["negative", -1],
    ["fraction", 1.5],
    ["max-int4", 2147483647],
    ["over-int4", 2147483648],
    ["2-pow-32", 4294967296],
    ["max-safe", 9007199254740991],
    ["over-safe", 9007199254740992],
    ["huge", 1e21],
    ["string", "1"],
    ["null", null],
    ["true", true],
    ["array", [1]],
  ];
  for (const [label, number] of numbers)
    add(`number-${label}`, pull(number), seeded([{ name: "build" }], [{ number: typeof number === "number" && number > 0 && number <= 2147483647 && Number.isInteger(number) ? number : 1, sha: SHA }]));
  add("number-missing", { commits: [], pullRequests: [{ repository: REPO }] });

  // ---- target caps ---------------------------------------------------------------
  const target = (index: number) => ({ repository: `host.example/acme/r${index}`, sha: index.toString(16).padStart(7, "0") });
  const pullTarget = (index: number) => ({ repository: `host.example/acme/r${index}`, number: index + 1 });
  for (const size of [49, 50, 51]) {
    add(`commits-${size}`, { commits: Array.from({ length: size }, (_, index) => target(index)), pullRequests: [] },
      seeded(Array.from({ length: size }, (_, index) => ({ repository: target(index).repository, sha: target(index).sha, name: `check-${index % 4}` }))));
    add(`pulls-${size}`, { commits: [], pullRequests: Array.from({ length: size }, (_, index) => pullTarget(index)) },
      seeded(
        Array.from({ length: size }, (_, index) => ({ repository: pullTarget(index).repository, sha: target(index).sha, name: "build" })),
        Array.from({ length: size }, (_, index) => ({ repository: pullTarget(index).repository, number: pullTarget(index).number, sha: target(index).sha })),
      ));
  }
  add("both-50", {
    commits: Array.from({ length: 50 }, (_, index) => target(index)),
    pullRequests: Array.from({ length: 50 }, (_, index) => pullTarget(index + 50)),
  }, seeded(
    [
      ...Array.from({ length: 50 }, (_, index) => ({ repository: target(index).repository, sha: target(index).sha, name: "own" })),
      ...Array.from({ length: 50 }, (_, index) => ({ repository: pullTarget(index + 50).repository, sha: target(index + 50).sha, name: "head" })),
    ],
    Array.from({ length: 50 }, (_, index) => ({ repository: pullTarget(index + 50).repository, number: pullTarget(index + 50).number, sha: target(index + 50).sha })),
  ));
  add("both-51-commits-bad-items", {
    commits: Array.from({ length: 51 }, () => 7),
    pullRequests: Array.from({ length: 51 }, () => "x"),
  });
  add("commits-50-bad-items", { commits: Array.from({ length: 50 }, (_, index) => ({ repository: index, sha: index })), pullRequests: [] });
  add("many-rows", { commits: Array.from({ length: 50 }, (_, index) => target(index)), pullRequests: [] },
    seeded(Array.from({ length: 50 * 12 }, (_, index) => ({
      repository: target(index % 50).repository,
      sha: target(index % 50).sha,
      name: `check ${Math.floor(index / 50)} ${["b", "A", "a", "B"][index % 4]}`,
      state: ["queued", "running", "passed", "failed", "skipped"][index % 5],
      startedAt: index % 3 === 0 ? BASE + index * 1000 : null,
      completedAt: index % 6 === 0 ? BASE + index * 1000 + 17 : null,
    }))));

  // ---- the rows themselves -------------------------------------------------------
  add("commit-without-rows", one(), seeded([{ sha: SHA2, name: "other" }]));
  add("commit-two-checks-url-and-times", one(), seeded([
    { name: "build", state: "running", url: "https://host.example/acme/app/runs/9", startedAt: BASE },
    { name: "lint", state: "failed", url: "", startedAt: BASE, completedAt: BASE + 1234 },
    { name: "test", state: "queued" },
    { name: "zeta", state: "skipped", completedAt: BASE + 5 },
  ]));
  add("commit-url-text", one(), seeded([
    { name: "a", url: "https://host.example/é?q=😀&r=\u2028" },
    { name: "b", url: "javascript:alert(1)" },
  ]));
  add("commit-times-millis-and-epoch", one(), seeded([
    { name: "a", startedAt: BASE + 7, completedAt: BASE + 999 },
    { name: "b", startedAt: 0, completedAt: -1 },
    { name: "c", startedAt: Date.UTC(2024, 1, 29, 23, 59, 59, 999) },
    { name: "d", startedAt: Date.UTC(9999, 11, 31, 23, 59, 59, 999), completedAt: Date.parse("0001-01-01T00:00:00Z") },
  ]));
  add("name-order-collation", one(), seeded([
    "B", "a", "A", "b", "_x", "-x", "x-y", "x_y", "x y", "xy", "10", "9", "é", "e", "E", "f", "z", "Z", "😀", "中", "ä", "az", "aZ", "Aa", "a b", "a-b", "a.b", "a_b", "ß", "ss", "İ", "i", "I", "ı",
    "build / test", "build/test", "Build", "build", "BUILD", " lead", "trail ", "",
  ].map((name) => ({ name }))));
  add("name-ties-across-commits", {
    commits: [...commits([REPO, SHA], [REPO, SHA2]), { repository: "host.example/acme/other", sha: SHA }],
    pullRequests: [{ repository: REPO, number: 2 }],
  }, seeded([
    { name: "build", state: "failed" },
    { name: "build", sha: SHA2, state: "passed" },
    { name: "Build", sha: SHA2 },
    { name: "lint", sha: SHA2 },
    { name: "lint" },
    { name: "build", repository: "host.example/acme/other" },
    { name: "a", repository: "host.example/acme/other", sha: SHA2 },
  ], [{ number: 2, sha: SHA2 }]));
  add("states-outside-the-enum", one(), seeded(
    ["neutral", "", "PASSED", "cancelled", "passed", "failed", "running ", "skipped", "queued", "running", "timed_out", "null"].map((state, index) => ({ name: `s${String(index).padStart(2, "0")}`, state })),
  ));
  add("only-states-outside-the-enum", one(), seeded([{ name: "a", state: "neutral" }, { name: "b", state: "" }]));
  add("other-sha-and-repo-same-names", one(), seeded([
    { name: "build" },
    { name: "build", sha: SHA2 },
    { name: "build", repository: "host.example/acme/other" },
    { name: "build", repository: "HOST.example/acme/app" },
    { name: "build", sha: SHA.toUpperCase() },
    { name: "short", sha: SHA.slice(0, 7) },
  ]));
  add("short-sha-does-not-prefix-match", one(SHA.slice(0, 7)), seeded([{ name: "full" }, { sha: SHA.slice(0, 7), name: "short" }]));
  add("duplicate-targets", {
    commits: commits([REPO, SHA], [REPO, SHA], [REPO, SHA2]),
    pullRequests: [{ repository: REPO, number: 3 }, { repository: REPO, number: 3 }],
  }, seeded([{ name: "a" }, { name: "b", sha: SHA2 }], [{ number: 3, sha: SHA2 }]));
  add("check-name-300", one(), seeded([{ name: "n".repeat(300) }, { name: "b" }]));
  add("check-name-301", one(), seeded([{ name: "n".repeat(301) }, { name: "b" }]));
  add("check-name-emoji-150", one(), seeded([{ name: "😀".repeat(150) }]));
  add("check-name-emoji-301", one(), seeded([{ name: "😀".repeat(301) }]));
  add("check-name-accents-301", one(), seeded([{ name: "é".repeat(301) }]));
  add("check-name-nul-stored-replaced", one(), seeded([{ name: "a\u0000b" }]));
  add("check-name-301-but-state-filtered", one(), seeded([{ name: "n".repeat(301), state: "neutral" }, { name: "b" }]));
  add("check-name-301-on-an-unasked-commit", one(), seeded([{ name: "n".repeat(301), sha: SHA2 }, { name: "b" }]));
  add("check-year-10000", one(), seeded([{ name: "a", startedAt: Date.UTC(10000, 0, 1) }]));
  add("check-year-10000-completed", one(), seeded([{ name: "a", completedAt: Date.UTC(10000, 0, 1) }]));
  add("check-year-10000-state-filtered", one(), seeded([{ name: "a", state: "neutral", startedAt: Date.UTC(10000, 0, 1) }, { name: "b" }]));
  add("check-year-200000", one(), seeded([{ name: "a", completedAt: Date.UTC(200000, 0, 1) }]));
  add("check-year-1-bc", one(), seeded([{ name: "a", rawStartedAt: "0001-01-01 00:00:00 BC" }]));
  add("check-year-4714-bc", one(), seeded([{ name: "a", rawStartedAt: "4714-11-24 00:00:00 BC" }]));
  add("check-infinity", one(), seeded([{ name: "a", rawStartedAt: "infinity" }]));
  add("check-minus-infinity", one(), seeded([{ name: "a", rawStartedAt: "-infinity" }]));
  add("check-year-1-bc-state-filtered", one(), seeded([{ name: "a", state: "neutral", rawStartedAt: "0001-01-01 00:00:00 BC" }, { name: "b" }]));
  add("check-year-1", one(), seeded([{ name: "a", startedAt: Date.parse("0001-01-01T00:00:00Z"), completedAt: Date.parse("0001-01-01T00:00:00.001Z") }]));
  add("check-year-10000-beats-a-long-name", one(), seeded([{ name: "n".repeat(301) }, { name: "b", startedAt: Date.UTC(10000, 0, 1) }]));
  add("check-year-10000-unasked", one(), seeded([{ name: "a" }, { name: "late", sha: SHA2, startedAt: Date.UTC(10000, 0, 1) }]));

  // ---- pull requests -------------------------------------------------------------
  add("pull-with-head-and-checks", pull(4), seeded([{ name: "build" }, { name: "lint", sha: SHA2 }], [{ number: 4, sha: SHA }]));
  add("pull-without-head", pull(4), seeded([{ name: "build" }]));
  add("pull-with-head-without-checks", pull(4), seeded([], [{ number: 4, sha: SHA }]));
  add("pull-head-of-another-number", pull(4), seeded([{ name: "build" }], [{ number: 5, sha: SHA }]));
  add("pull-head-of-another-repository", pull(4), seeded([{ name: "build" }], [{ number: 4, sha: SHA, repository: "host.example/acme/other" }]));
  add("pull-and-commit-same-head", { commits: one().commits, pullRequests: pull(4).pullRequests }, seeded([{ name: "a" }, { name: "b" }], [{ number: 4, sha: SHA }]));
  add("two-pulls-one-head", { commits: [], pullRequests: pull(4).pullRequests.concat(pull(9).pullRequests) }, seeded([{ name: "a" }], [{ number: 4, sha: SHA }, { number: 9, sha: SHA }]));
  for (const [label, sha] of [
    ["not-hex", "not-a-sha"],
    ["short", "abcdef"],
    ["seven", "abcdef0"],
    ["upper", "ABCDEF0"],
    ["65", "a".repeat(65)],
    ["empty", ""],
  ] as const) {
    add(`pull-head-${label}`, pull(4), seeded([{ name: "build", sha }], [{ number: 4, sha }]));
    add(`pull-head-${label}-unasked`, { commits: one().commits, pullRequests: pull(7).pullRequests }, seeded([{ name: "build" }], [{ number: 4, sha }]));
  }
  add("pull-number-max-int4", pull(2147483647), seeded([{ name: "build" }], [{ number: 2147483647, sha: SHA }]));
  add("pull-head-updated-later-wins-not-our-concern", pull(4), seeded([{ name: "build" }], [{ number: 4, sha: SHA, updatedAt: BASE + 99 }]));

  // ---- other Spaces and organizations ---------------------------------------------------
  const crowd = (where: Where): CheckSeed[] => [
    { space: where, name: "theirs", state: "failed" },
    { space: where, name: "build", state: "failed" },
  ];
  add("other-space-rows-are-invisible", one(), seeded([...crowd(1), ...crowd(2), { name: "mine" }]));
  add("other-space-rows-only", one(), seeded(crowd(1)));
  add("foreign-organization-rows-only", one(), seeded(crowd("foreign")));
  add("foreign-organization-and-own", one(), seeded([...crowd("foreign"), { name: "mine" }]));
  add("active-space-1-sees-its-own", one(), { space: 1, ...seeded([...crowd(1), { name: "mine" }, { space: 2, name: "third" }]) });
  add("active-space-2-sees-its-own", one(), { space: 2, ...seeded([...crowd(1), { name: "mine" }, { space: 2, name: "third" }]) });
  add("pull-head-of-another-space-is-invisible", pull(4), seeded([{ name: "build" }, { space: 1, name: "elsewhere" }], [{ space: 1, number: 4, sha: SHA }]));
  add("pull-head-of-another-space-is-visible-there", pull(4), { space: 1, ...seeded([{ name: "build" }, { space: 1, name: "elsewhere" }], [{ space: 1, number: 4, sha: SHA }]) });
  add("pull-head-of-a-foreign-organization", pull(4), seeded([{ name: "build" }, { space: "foreign", name: "elsewhere" }], [{ space: "foreign", number: 4, sha: SHA }]));
  add("own-head-names-a-sha-only-another-space-has", pull(4), seeded([{ space: 1, name: "elsewhere" }], [{ number: 4, sha: SHA }]));
  add("same-keys-in-two-spaces", { commits: one().commits, pullRequests: pull(4).pullRequests }, seeded([
    { space: 0, name: "zero" },
    { space: 1, name: "one" },
    { space: 2, name: "two" },
    { space: "foreign", name: "foreign" },
  ], [
    { space: 0, number: 4, sha: SHA2 },
    { space: 1, number: 4, sha: SHA },
  ]));
  // ---- review round 1 (lane-t-review): infinity beside a state filter, date edges, ordering over 160 names, fuzz ----
  {
    // infinity on a row TypeScript never converts (state outside the enum) or never selects
    add("inf-state-filtered", one(), seeded([{ name: "a", state: "neutral", rawStartedAt: "infinity" }, { name: "b" }]));
    add("minusinf-state-filtered", one(), seeded([{ name: "a", state: "bogus", rawStartedAt: "-infinity" }, { name: "b" }]));
    add("inf-unasked-sha", one(), seeded([{ name: "a", sha: SHA2, rawStartedAt: "infinity" }, { name: "b" }]));
    add("inf-asked", one(), seeded([{ name: "a", rawStartedAt: "infinity" }, { name: "b" }]));
    add("inf-completed-asked", one(), seeded([{ name: "a", rawCompletedAt: "infinity" }, { name: "b" }]));
    add("inf-state-filtered-completed", one(), seeded([{ name: "a", state: "neutral", rawCompletedAt: "-infinity" }, { name: "b" }]));
    // BC / large years on completedAt too, and state-filtered
    add("bc-completed", one(), seeded([{ name: "a", rawCompletedAt: "0044-03-15 12:00:00 BC" }]));
    add("bc-completed-filtered", one(), seeded([{ name: "a", state: "neutral", rawCompletedAt: "0044-03-15 12:00:00 BC" }, { name: "b" }]));
    // low and edge years through Prisma's own date parsing
    for (const [label, text] of [
      ["y0001-ms", "0001-01-01 00:00:00.001"],
      ["y0001-last", "0001-12-31 23:59:59.999"],
      ["y0050", "0050-06-15 12:34:56.789"],
      ["y0099", "0099-12-31 23:59:59.999"],
      ["y0100", "0100-01-01 00:00:00"],
      ["y0100-feb29", "0100-02-28 00:00:00"],
      ["y0400-feb29", "0400-02-29 00:00:00"],
      ["y0999", "0999-07-04 01:02:03.004"],
      ["y1000", "1000-01-01 00:00:00"],
      ["y1582", "1582-10-10 10:10:10.101"],
      ["y1900", "1900-02-28 23:59:59.999"],
      ["y1969", "1969-12-31 23:59:59.999"],
      ["y1970", "1970-01-01 00:00:00.000"],
      ["y2038", "2038-01-19 03:14:08.000"],
      ["y2100", "2100-02-28 23:59:59.999"],
      ["y9999", "9999-12-31 23:59:59.999"],
      ["y10000", "10000-01-01 00:00:00"],
      ["y275760", "275760-09-13 00:00:00.001"],
      ["y294276", "294276-12-31 23:59:59.999"],
    ] as const) {
      add(`date-${label}-started`, one(), seeded([{ name: "a", rawStartedAt: text }]));
      add(`date-${label}-completed`, one(), seeded([{ name: "a", rawCompletedAt: text }]));
    }
    // many names, ordering
    const rnd = (() => { let s = 12345; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); })();
    const alphabet = ["a", "A", "b", "B", "é", "É", "e", "z", "Z", "-", "_", " ", ".", "/", "0", "9", "ß", "ǆ", "ǅ", "İ", "ı", "😀", "中", "ä", "ñ", "\u0301", "\u00a0", "\u200b", "ﬁ", "Å", "\u212b"];
    const names = new Set<string>();
    while (names.size < 160) {
      let n = ""; const len = 1 + Math.floor(rnd() * 5);
      for (let i = 0; i < len; i += 1) n += alphabet[Math.floor(rnd() * alphabet.length)];
      names.add(n);
    }
    add("order-160-random", one(), seeded([...names].map((name) => ({ name }))));
    add("order-160-random-two-commits", { commits: [{ repository: REPO, sha: SHA }, { repository: REPO, sha: SHA2 }], pullRequests: [] },
      seeded([...names].map((name, i) => ({ name, sha: i % 2 ? SHA : SHA2 }))));
    // fuzz: both queries over a spread of repositories, shas, pulls with shared names
    const repos = [REPO, "host.example/acme/other", "a/b/c", "😀/b/c", "\ufffd/b/c"];
    const shas = [SHA, SHA2, "abcdef0", "ffffffff"];
    const rows: CheckSeed[] = []; const heads: HeadSeed[] = [];
    let k = 0;
    for (const r of repos) for (const s of shas) for (const n of ["x", "Y", "z"]) rows.push({ repository: r, sha: s, name: n, state: ["queued", "running", "passed", "failed", "skipped", "other"][k++ % 6] });
    repos.forEach((r, i) => { heads.push({ repository: r, number: i + 1, sha: shas[i % shas.length] }); heads.push({ repository: r, number: 100 + i, sha: shas[(i + 1) % shas.length] }); });
    add("fuzz-all", {
      commits: repos.flatMap((r) => shas.map((s) => ({ repository: r, sha: s }))),
      pullRequests: repos.flatMap((r, i) => [{ repository: r, number: i + 1 }, { repository: r, number: 100 + i }, { repository: r, number: 999 }]),
    }, seeded(rows, heads));
    // U+FFFD in input and stored vs lone surrogate input
    add("fffd-input-matches", one(SHA, "\ufffd/b/c"), seeded([{ repository: "\ufffd/b/c", name: "a" }]));
    add("fffd-and-surrogate-input", { commits: [{ repository: "\ufffd/b/c", sha: SHA }, { repository: "\ud800/b/c", sha: SHA }], pullRequests: [{ repository: "\ufffd/b/c", number: 1 }, { repository: "\ud800/b/c", number: 1 }] },
      seeded([{ repository: "\ufffd/b/c", name: "a" }], [{ repository: "\ufffd/b/c", number: 1, sha: SHA }]));
    // names around the cap in lone/astral and combining forms
    add("name-300-combining", one(), seeded([{ name: "e\u0301".repeat(150) }]));
    add("name-301-combining", one(), seeded([{ name: "e\u0301".repeat(150) + "e" }]));
    add("name-300-bmp-max", one(), seeded([{ name: "\uffff".repeat(300) }]));
    add("name-301-bmp-max", one(), seeded([{ name: "\uffff".repeat(301) }]));
    add("name-1000", one(), seeded([{ name: "q".repeat(1000) }]));
    add("name-300-astral-mixed", one(), seeded([{ name: "a" + "😀".repeat(149) + "b" }]));
    add("name-301-astral-mixed", one(), seeded([{ name: "a" + "😀".repeat(149) + "bc" }]));
    // url shapes
    add("url-weird", one(), seeded([{ name: "a", url: "\u0000x".slice(1) }, { name: "b", url: " " }, { name: "c", url: "😀".repeat(1000) }, { name: "d", url: "\ufffd" }, { name: "e", url: "\\u0041\"quote" }]));
    // PR numbers: duplicates/identical across repos
    add("pull-dups-and-others", { commits: [], pullRequests: [{ repository: REPO, number: 1 }, { repository: "a/b/c", number: 1 }, { repository: REPO, number: 1 }, { repository: REPO, number: 2147483647 }] },
      seeded([{ name: "a" }, { name: "b", repository: "a/b/c", sha: SHA2 }], [{ number: 1, sha: SHA }, { repository: "a/b/c", number: 1, sha: SHA2 }, { number: 2147483647, sha: SHA }]));
    add("pull-over-int4-plus-bad-nul", { commits: [], pullRequests: [{ repository: "a/b/c\u0000", number: 2147483648 }] });
    add("pull-over-int4-with-commit-only", { commits: [{ repository: REPO, sha: SHA }], pullRequests: [{ repository: REPO, number: 3000000000 }] }, seeded([{ name: "a" }]));
    add("pull-over-int4-no-seed", pull(3000000000));
    add("pull-over-int4-and-bad-head-and-long", { commits: [], pullRequests: [{ repository: REPO, number: 5 }, { repository: REPO, number: 3000000000 }] }, seeded([{ name: "n".repeat(301) }], [{ number: 5, sha: SHA }]));
    add("pull-nul-and-commits-ok", { commits: [{ repository: REPO, sha: SHA }], pullRequests: [{ repository: "a/b/\u0000", number: 5 }] }, seeded([{ name: "x" }]));
    add("commit-nul-sha-ok-heads", { commits: [{ repository: "a/b/\u0000", sha: SHA }], pullRequests: [{ repository: REPO, number: 5 }] }, seeded([{ name: "x" }], [{ number: 5, sha: SHA }]));
    // 100-wide uniform load
    add("fifty-duplicate-commits", { commits: Array.from({ length: 50 }, () => ({ repository: REPO, sha: SHA })), pullRequests: Array.from({ length: 50 }, () => ({ repository: REPO, number: 7 })) },
      seeded([{ name: "a" }, { name: "B" }], [{ number: 7, sha: SHA }]));
    // head row sha empty / uppercase but a state-filtered row only
    add("head-nonhex-and-unknown-state-rows", pull(4), seeded([{ name: "a", sha: "NOTHEX", state: "neutral" }], [{ number: 4, sha: "NOTHEX" }]));
    add("head-nonhex-checks-empty", pull(4), seeded([], [{ number: 4, sha: "ZZZZZZZ" }]));
    // active space switching with identical keys
    for (const space of [0, 1, 2] as const)
      add(`space-${space}-same-keys`, { commits: one().commits, pullRequests: pull(4).pullRequests }, { space, ...seeded([
        { space: 0, name: "zero" }, { space: 1, name: "one" }, { space: 2, name: "two" }, { space: "foreign", name: "foreign" }],
        [{ space: 0, number: 4, sha: SHA2 }, { space: 1, number: 4, sha: SHA }, { space: 2, number: 4, sha: SHA }]) });
    // request shape extras
    add("proto-key", new RawJSON('{"__proto__":{"x":1},"commits":[],"pullRequests":[]}'));
    add("constructor-key", new RawJSON('{"constructor":1,"commits":[],"pullRequests":[]}'));
    add("deep-nesting", new RawJSON('{"commits":[[[[[[[[[[1]]]]]]]]]],"pullRequests":[]}'));
    add("bom-prefix", new RawJSON('\ufeff{"commits":[],"pullRequests":[]}'));
    add("trailing-garbage", new RawJSON('{"commits":[],"pullRequests":[]} x'));
    add("number-as-big-int-literal", new RawJSON('{"commits":[],"pullRequests":[{"repository":"a/b/c","number":12345678901234567890}]}'));
    add("number-1e5", new RawJSON('{"commits":[],"pullRequests":[{"repository":"a/b/c","number":1e5}]}'), seeded([{ name: "a" }], [{ repository: "a/b/c", number: 100000, sha: SHA }]));
    add("number-100.0", new RawJSON('{"commits":[],"pullRequests":[{"repository":"a/b/c","number":100.0}]}'), seeded([{ name: "a", repository: "a/b/c" }], [{ repository: "a/b/c", number: 100, sha: SHA }]));
  }
  return cases;
}
