/**
 * Emits the fixtures behind `internal/procedures/commitchecks` (Lane T, `commitChecks.list`), both
 * produced by the real TypeScript:
 *
 *  - `inputs`: the contract's input schema (taken from the app contract) run over a deterministic
 *    corpus, recording the exact zod issues; the Go parser must give the same issue array for every
 *    raw body (JS `\s` in repositories, UTF-16 lengths, 50/51 targets, integer bounds).
 *  - `assemble`: the real `listCommitChecks` (packages/db/src/checks/commit-checks.ts) over a stub
 *    of the two Prisma reads, then the contract's output schema over its result: what the router
 *    answers for stored rows (state filter, exact matching, name/date/head validity) is the Go
 *    `assemble`'s oracle.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/commitchecks-fixture.mts inputs \
 *     > apps/api-go/internal/procedures/commitchecks/testdata/input-cases.json
 *   node_modules/.bin/tsx apps/api-go/tools/commitchecks-fixture.mts assemble \
 *     > apps/api-go/internal/procedures/commitchecks/testdata/assemble-cases.json
 */
import { listCommitChecks } from "../../../packages/db/src/checks/commit-checks.ts";
import { ABSENT, inputSchema, issuesFor, outputSchema, ROOT_PROBES, SCALARS } from "../../../packages/adapters/src/contracts/q-corpus.js";

const mode = process.argv[2];

const REPO = "host.example/acme/app";
const SHA = "abcdef0123456789abcdef0123456789abcdef01";

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function inputs() {
  const schema = inputSchema("commitChecks.list");
  const repositories: unknown[] = [
    REPO,
    "a/b/c",
    "a/b/",
    "a//b",
    "/b/c",
    "a/b",
    "a/b/c/d",
    "a/b/c/",
    "/a/b/c",
    "ab/c/d",
    "",
    "x",
    "////",
    "host.example/acme/ app",
    "host.example/ac me/app",
    "host.example/acme/app\n",
    " host.example/acme/app",
    "host.example/acme/app ",
    "host.example/acme/\tapp",
    ...[
      "\u00a0", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007",
      "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", "\u000b", "\u000c",
      "\u200b", "\u180e", "\u0085", "\u200c", "\u2060", "\u001c", "\u001f",
    ].flatMap((space) => [`host.example/acme/ap${space}p`, `host.example/${space}/app`]),
    "héllo.example/ünï/çödé",
    "😀/😀/😀",
    "😀/b/c",
    "\ud800/b/c",
    "a/\udc00/c",
    "a/b/\ud83d",
    "a/b/c\u0000",
    "a/b/\u0000",
    "a\u0000/b/c",
    `a/b/${"x".repeat(296)}`,
    `a/b/${"x".repeat(295)}`,
    `a/b/${"x".repeat(297)}`,
    `a/b/${"é".repeat(296)}`,
    `a/b/${"é".repeat(297)}`,
    `a/b/${"😀".repeat(148)}`,
    `a/b/${"😀".repeat(149)}`,
    `a/b/${"😀".repeat(200)}`,
    `a/b/${"😀".repeat(300)}`,
    `a/b/${"😀".repeat(400)}`,
    `a/b/${"\ud83d".repeat(297)}`,
    `${"x".repeat(150)}/${"y".repeat(100)}/${"z".repeat(50)}`,
    `${"x".repeat(150)}/${"y".repeat(100)}/${"z".repeat(51)}`,
    `${"x".repeat(150)}/${"y".repeat(100)}/${" ".repeat(51)}`,
    "UPPER/Case/Repo",
    ...SCALARS,
    { length: 5 },
    { length: 400 },
    ["a/b/c"],
    ["a/b/c", "d"],
    [1, 2, 3, 4, 5],
    "x".repeat(400),
  ];
  const shas: unknown[] = [
    SHA,
    "abcdef0",
    "abcdef",
    "a".repeat(6),
    "a".repeat(7),
    "a".repeat(63),
    "a".repeat(64),
    "a".repeat(65),
    "0".repeat(64),
    "ABCDEF0",
    "abcdefg",
    "abcdef0\n",
    " abcdef0",
    "abc def0",
    "abcdef0\u00a0",
    "abcdef\u0663",
    "ａｂｃｄｅｆ０",
    "😀".repeat(7),
    "\ud800abcdef0",
    "abcdef0\u0000",
    "",
    ...SCALARS,
    { length: 7 },
    ["abcdef0"],
    ["abcdef0", "b"],
  ];
  const numbers: unknown[] = [
    1,
    2,
    7,
    2147483647,
    2147483648,
    4294967296,
    9007199254740991,
    9007199254740992,
    0,
    -1,
    1.5,
    1e21,
    1e400,
    -1e400,
    5e-324,
    "1",
    ...SCALARS,
    ABSENT,
  ];
  const wrap = (items: unknown[] | unknown, key: "commits" | "pullRequests") =>
    JSON.stringify(key === "commits" ? { commits: items, pullRequests: [] } : { commits: [], pullRequests: items });
  const encodeItem = (item: Record<string, unknown>) => {
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item)) if (value !== ABSENT) copy[key] = value;
    return copy;
  };
  const raws = new Set<string | null>(ROOT_PROBES);
  raws.add(JSON.stringify({ commits: [], pullRequests: [] }));
  for (const repository of repositories) {
    raws.add(wrap([encodeItem({ repository, sha: SHA })], "commits"));
    raws.add(wrap([encodeItem({ repository, number: 1 })], "pullRequests"));
    raws.add(wrap([encodeItem({ repository, sha: "x" })], "commits"));
  }
  for (const sha of shas) raws.add(wrap([encodeItem({ repository: REPO, sha })], "commits"));
  for (const number of numbers) {
    raws.add(wrap([encodeItem({ repository: REPO, number })], "pullRequests"));
    raws.add(wrap([encodeItem({ repository: "x", number })], "pullRequests"));
  }
  for (const value of [ABSENT, ...SCALARS, [[]], [{}], [null], ["x"], [[1]], [1, 2], [{ repository: REPO }]]) {
    for (const key of ["commits", "pullRequests"] as const) {
      const body: Record<string, unknown> = { commits: [], pullRequests: [], [key]: value };
      for (const [name, entry] of Object.entries(body)) if (entry === ABSENT) delete body[name];
      raws.add(JSON.stringify(body));
    }
  }
  const good = { repository: REPO, sha: SHA };
  const goodPull = { repository: REPO, number: 3 };
  for (const size of [0, 1, 2, 49, 50, 51, 52, 100]) {
    raws.add(wrap(Array.from({ length: size }, () => good), "commits"));
    raws.add(wrap(Array.from({ length: size }, () => goodPull), "pullRequests"));
    raws.add(wrap(Array.from({ length: size }, (_, index) => ({ repository: "bad", sha: index })), "commits"));
    raws.add(wrap(Array.from({ length: size }, (_, index) => ({ repository: index, number: "n" })), "pullRequests"));
    raws.add(JSON.stringify({
      commits: Array.from({ length: size }, () => good),
      pullRequests: Array.from({ length: size }, () => goodPull),
    }));
  }
  raws.add(JSON.stringify({ commits: Array.from({ length: 51 }, () => good), pullRequests: Array.from({ length: 51 }, () => "x") }));
  raws.add(JSON.stringify({ commits: Array.from({ length: 51 }, () => 1), pullRequests: [{ repository: 4 }] }));
  raws.add('{"commits":[],"commits":[{"repository":"x"}],"pullRequests":[]}');
  raws.add('{"commits":[{"repository":"a/b/c","sha":"abcdef0","extra":1}],"pullRequests":[{"repository":"a/b/c","number":1,"extra":[]}],"other":null}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":1.0}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":1e0}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":1E1}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":10e-1}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":-0}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/b/c","number":0.1e1}],"commits":[]}');
  raws.add('{"pullRequests":[{"repository":"a/\\ud800/c","number":1}],"commits":[{"repository":"\\udc00/b/c","sha":"abcdef0"}]}');
  const next = lcg(41);
  const pick = <T,>(pool: T[]) => pool[Math.floor(next() * pool.length)];
  for (let round = 0; round < 500; round += 1) {
    const commits = Array.from({ length: Math.floor(next() * 5) }, () =>
      next() < 0.2 ? pick(SCALARS) : encodeItem({ repository: pick(repositories), sha: pick(shas) }),
    );
    const pullRequests = Array.from({ length: Math.floor(next() * 5) }, () =>
      next() < 0.2 ? pick(SCALARS) : encodeItem({ repository: pick(repositories), number: pick(numbers) }),
    );
    raws.add(JSON.stringify({ commits, pullRequests }));
  }
  return [...raws].map((raw) => ({ raw, ...issuesFor(schema, raw) })).map(({ raw, issues }) => ({ raw, issues }));
}

type Row = {
  repository: string;
  headSha: string;
  name: string;
  state: string;
  url: string | null;
  startedAt: number | null;
  completedAt: number | null;
};
type Head = { repository: string; number: number; headSha: string };
type Scenario = {
  name: string;
  input: { commits: Array<{ repository: string; sha: string }>; pullRequests: Array<{ repository: string; number: number }> };
  heads: Head[];
  rows: Row[];
};

/** What Prisma hands back for a stored timestamp: outside years 0001-9999 it is an Invalid Date. */
const prismaDate = (millis: number | null) =>
  millis === null
    ? null
    : millis < Date.parse("0001-01-01T00:00:00Z") || millis > Date.parse("9999-12-31T23:59:59.999Z")
      ? new Date(Number.NaN)
      : new Date(millis);

const T0 = Date.UTC(2026, 2, 1, 10, 0, 0);
const row = (name: string, extra: Partial<Row> = {}): Row => ({
  repository: REPO,
  headSha: SHA,
  name,
  state: "passed",
  url: null,
  startedAt: null,
  completedAt: null,
  ...extra,
});

function scenarios(): Scenario[] {
  const out: Scenario[] = [];
  const add = (name: string, input: Scenario["input"], heads: Head[], rows: Row[]) =>
    out.push({ name, input, heads, rows });
  const commit = (sha = SHA, repository = REPO) => ({ repository, sha });
  const pull = (number: number, repository = REPO) => ({ repository, number });
  const head = (number: number, headSha = SHA, repository = REPO): Head => ({ repository, number, headSha });

  add("empty", { commits: [], pullRequests: [] }, [], []);
  add("commit-without-rows", { commits: [commit()], pullRequests: [] }, [], []);
  add("commit-with-rows", { commits: [commit()], pullRequests: [] }, [], [
    row("build", { state: "running", url: "https://host.example/runs/9", startedAt: T0 }),
    row("lint", { state: "failed", url: "", startedAt: T0, completedAt: T0 + 1234 }),
    row("test", { state: "queued" }),
    row("zeta", { state: "skipped", completedAt: T0 }),
  ]);
  add("pull-with-head-and-rows", { commits: [], pullRequests: [pull(4)] }, [head(4)], [row("build")]);
  add("pull-without-head", { commits: [], pullRequests: [pull(4)] }, [], [row("build")]);
  add("pull-with-head-without-rows", { commits: [], pullRequests: [pull(4)] }, [head(4)], []);
  add("pull-head-other-number", { commits: [], pullRequests: [pull(4)] }, [head(5)], [row("build")]);
  add("states-outside-the-enum", { commits: [commit()], pullRequests: [] }, [], [
    row("a", { state: "neutral" }),
    row("b", { state: "passed" }),
    row("c", { state: "" }),
    row("d", { state: "PASSED" }),
    row("e", { state: "cancelled" }),
    row("f", { state: "failed" }),
    row("g", { state: "running " }),
    row("h", { state: "skipped" }),
    row("i", { state: "queued" }),
    row("j", { state: "running" }),
  ]);
  const longs: Array<[string, string]> = [
    ["300", "n".repeat(300)],
    ["301", "n".repeat(301)],
    ["emoji-149", "😀".repeat(149)],
    ["emoji-300", "😀".repeat(300)],
    ["emoji-301", "😀".repeat(301)],
    ["emoji-400", "😀".repeat(400)],
    ["accent-300", "é".repeat(300)],
    ["accent-301", "é".repeat(301)],
    ["mixed-300", `${"é".repeat(100)}${"😀".repeat(100)}`],
    ["mixed-301", `${"é".repeat(100)}${"😀".repeat(101)}`],
    ["empty-name", ""],
  ];
  for (const [label, name] of longs)
    add(`name-${label}`, { commits: [commit()], pullRequests: [] }, [], [row("a"), row(name)]);
  add("name-too-long-but-unselected", { commits: [commit()], pullRequests: [] }, [], [
    row("ok"),
    row("n".repeat(301), { headSha: "bbbbbbb" }),
    row("n".repeat(301), { repository: "other/acme/app" }),
    row("x", { startedAt: Date.UTC(10000, 0, 1), headSha: "ccccccc" }),
  ]);
  add("year-10000-on-a-state-filtered-row", { commits: [commit()], pullRequests: [] }, [], [
    row("a", { state: "neutral", startedAt: Date.UTC(10000, 0, 1) }),
    row("b"),
  ]);
  add("year-10000-beats-a-long-name", { commits: [commit()], pullRequests: [] }, [], [
    row("n".repeat(301)),
    row("b", { completedAt: Date.UTC(10000, 0, 1) }),
  ]);
  add("state-outside-enum-and-long-name", { commits: [commit()], pullRequests: [] }, [], [
    row("n".repeat(301), { state: "neutral" }),
    row("fine"),
  ]);
  const dates: Array<[string, number]> = [
    ["epoch", 0],
    ["year-0", Date.parse("0000-01-01T00:00:00Z")],
    ["year-9999-end", Date.UTC(9999, 11, 31, 23, 59, 59, 999)],
    ["year-10000", Date.UTC(10000, 0, 1)],
    ["year-minus-1", -62198755200000],
    ["year-275760", 8.64e15],
    ["millis", T0 + 7],
    ["before-epoch", -1],
    ["leap-day", Date.UTC(2024, 1, 29, 12, 0, 0, 1)],
  ];
  for (const [label, at] of dates) {
    add(`started-${label}`, { commits: [commit()], pullRequests: [] }, [], [row("a", { startedAt: at })]);
    add(`completed-${label}`, { commits: [commit()], pullRequests: [] }, [], [row("a", { completedAt: at })]);
  }
  for (const [label, headSha] of [
    ["not-hex", "not-a-sha"],
    ["short", "abcdef"],
    ["seven", "abcdef0"],
    ["upper", "ABCDEF0"],
    ["sixty-four", "a".repeat(64)],
    ["sixty-five", "a".repeat(65)],
    ["empty", ""],
    ["newline", "abcdef0\n"],
  ] as const) {
    add(`head-${label}`, { commits: [], pullRequests: [pull(1)] }, [head(1, headSha)], [row("a", { headSha })]);
    add(`head-${label}-unrelated-pull`, { commits: [commit()], pullRequests: [pull(2)] }, [head(1, headSha)], [row("a")]);
  }
  add("duplicates", { commits: [commit(), commit()], pullRequests: [pull(4), pull(4), pull(5)] }, [head(4), head(5, "bbbbbbb")], [
    row("a"),
    row("b", { headSha: "bbbbbbb" }),
  ]);
  add("commit-is-also-a-head", { commits: [commit()], pullRequests: [pull(4)] }, [head(4)], [row("a"), row("b")]);
  add("two-pulls-one-head", { commits: [], pullRequests: [pull(4), pull(9)] }, [head(4), head(9)], [row("a")]);
  add("same-name-in-two-commits", { commits: [commit(), commit("bbbbbbb")], pullRequests: [] }, [], [
    row("build", { state: "failed" }),
    row("build", { headSha: "bbbbbbb", state: "passed" }),
    row("lint", { headSha: "bbbbbbb" }),
    row("lint"),
  ]);
  add("other-repository-same-sha", { commits: [commit()], pullRequests: [] }, [], [
    row("a"),
    row("b", { repository: "host.example/acme/other" }),
    row("c", { repository: "HOST.example/acme/app" }),
  ]);
  add("unicode-names-keep-the-given-order", { commits: [commit()], pullRequests: [] }, [], [
    row("B"),
    row("a"),
    row("é"),
    row("😀"),
    row("Z"),
    row("_x"),
    row("10"),
    row("9"),
  ]);
  add("surrogate-input-never-matches-the-stored-replacement", {
    commits: [commit(SHA, "\ud800/b/c")],
    pullRequests: [pull(1, "\ud800/b/c")],
  }, [head(1, SHA, "\ufffd/b/c")], [row("a", { repository: "\ufffd/b/c" })]);
  add("null-url-and-empty-url", { commits: [commit()], pullRequests: [] }, [], [
    row("a", { url: null }),
    row("b", { url: "" }),
    row("c", { url: "https://x/\u00e9?q=\ud83d\ude00" }),
  ]);

  const next = lcg(97);
  const pickFrom = <T,>(pool: T[]) => pool[Math.floor(next() * pool.length)];
  const repos = [REPO, "a/b/c", "h/o/r"];
  const shaPool = [SHA, "bbbbbbb", "ccccccc", "ddddddd"];
  const states = ["queued", "running", "passed", "failed", "skipped", "neutral", "bogus"];
  const names = ["a", "b", "c", "build", "lint", "n".repeat(300), "n".repeat(301), "😀", "é", ""];
  for (let round = 0; round < 80; round += 1) {
    const count = (limit: number) => Math.floor(next() * limit);
    const commits = Array.from({ length: count(4) }, () => commit(pickFrom(shaPool), pickFrom(repos)));
    const pulls = Array.from({ length: count(4) }, () => pull(1 + count(4), pickFrom(repos)));
    const heads: Head[] = [];
    for (const repository of repos)
      for (let number = 1; number <= 4; number += 1)
        if (next() < 0.5) heads.push(head(number, next() < 0.1 ? "zzz" : pickFrom(shaPool), repository));
    const rows: Row[] = [];
    for (let index = 0; index < count(12); index += 1)
      rows.push(
        row(pickFrom(names), {
          repository: pickFrom(repos),
          headSha: pickFrom(shaPool),
          state: pickFrom(states),
          startedAt: next() < 0.4 ? T0 + count(100000) : next() < 0.05 ? Date.UTC(10000, 0, 1) : null,
          url: next() < 0.5 ? `https://x/${count(9)}` : null,
        }),
      );
    // Rows are unique by repository, sha and name, as the primary key makes them.
    const seen = new Set<string>();
    const unique = rows.filter((entry) => {
      const id = JSON.stringify([entry.repository, entry.headSha, entry.name]);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    unique.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    add(`random-${round}`, { commits, pullRequests: pulls }, heads, unique);
  }
  return out;
}

async function assemble() {
  const schema = outputSchema("commitChecks.list");
  const results = [];
  for (const scenario of scenarios()) {
    const matches = (where: { OR: Array<Record<string, unknown>> }, entry: Record<string, unknown>, fields: string[]) =>
      where.OR.some((clause) => fields.every((field) => clause[field] === entry[field]));
    const prisma = {
      pullRequestHead: {
        findMany: async ({ where }: any) =>
          scenario.heads.filter((entry) => matches(where, entry, ["repository", "number"])),
      },
      commitCheck: {
        findMany: async ({ where }: any) =>
          scenario.rows
            .filter((entry) => matches(where, entry, ["repository", "headSha"]))
            .map((entry) => ({
              ...entry,
              startedAt: prismaDate(entry.startedAt),
              completedAt: prismaDate(entry.completedAt),
            })),
      },
    };
    let outcome = "ok";
    let answer: unknown = null;
    try {
      const result = await listCommitChecks(prisma as never, "space", scenario.input);
      const parsed = schema.safeParse(JSON.parse(JSON.stringify(result)));
      if (parsed.success) answer = JSON.parse(JSON.stringify(parsed.data));
      else outcome = "Output validation failed";
    } catch {
      // toISOString of an Invalid Date throws: the router answers an unhandled 500.
      outcome = "Internal server error";
    }
    results.push({ ...scenario, outcome, result: answer });
  }
  return results;
}

if (mode === "inputs") {
  const entries = inputs();
  const lines = ["["];
  entries.forEach((entry, position) => lines.push(` ${JSON.stringify(entry)}${position < entries.length - 1 ? "," : ""}`));
  lines.push("]");
  process.stdout.write(`${lines.join("\n")}\n`);
} else if (mode === "assemble") {
  const results = await assemble();
  const lines = ["["];
  results.forEach((entry, position) => lines.push(` ${JSON.stringify(entry)}${position < results.length - 1 ? "," : ""}`));
  lines.push("]");
  process.stdout.write(`${lines.join("\n")}\n`);
} else {
  throw new Error("usage: commitchecks-fixture.mts inputs|assemble");
}
