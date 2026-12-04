/**
 * Emits the fixtures behind the lane U "conditional constant" procedures: the ones TypeScript
 * answers with a constant (or a fixed refusal) only while a feature is off, and hands to the
 * feature's own code when it is on (`internal/procedures/conditional`).
 *
 *   analytics.screen                      {ok:true} without a product analytics client
 *   cloudComputers.list                   null without billing
 *   billing.* (12), cloudComputers.setSize  NOT_FOUND "Billing is not enabled" without billing
 *   paymentWallet.connect                 NOT_FOUND "Not Found" without a wallet provider
 *   notifications.followWorkActivity      {following:false} without the Live Activity push key
 *   notifications.registerWorkActivityStarts  {ok:true} without it
 *
 * Default mode writes `conditional.json`, the runtime fixture the Go package embeds. Every answer is
 * what the SHIPPED handler returns: the real `accountRoutes` / `paymentWalletRoutes` are built over
 * a deployment with none of the optional services (`deps = {}`) and each handler is called, so
 * the error codes and texts, and the outputs, are TypeScript's own, never typed in Go. The enums the
 * input schemas list come from the contract's own zod enums.
 *
 * `cases` mode writes `conditional-cases.json`: each input schema (taken from the app contract)
 * run over a deterministic corpus, with the exact zod issues, which the Go parsers must reproduce.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/conditional-fixture.mts \
 *     > apps/api-go/internal/procedures/conditional/testdata/conditional.json
 *   node_modules/.bin/tsx apps/api-go/tools/conditional-fixture.mts cases \
 *     > apps/api-go/internal/procedures/conditional/testdata/conditional-cases.json
 */
import { AnalyticsScreen, AnalyticsSurface } from "../../../packages/contracts/src/account/analytics.ts";
import {
  ByokIntervalSchema,
  ByokTierSchema,
  MODEL_CREDIT_AMOUNTS,
  PlanLayoutSchema,
} from "../../../packages/contracts/src/billing/billing.ts";
import { ComputerSizeSchema } from "../../../packages/contracts/src/computers/computer.ts";
import {
  ABSENT,
  type CorpusEntry,
  inputSchema,
  lengthProbes,
  objectCorpus,
  ROOT_PROBES,
  SCALARS,
} from "../../../packages/adapters/src/contracts/q-corpus.js";

const BILLING_PROCEDURES = [
  "billing.selectFunding",
  "billing.purchaseCredits",
  "billing.setMonthlyCredits",
  "billing.status",
  "billing.computerUsage",
  "billing.refresh",
  "billing.checkout",
  "billing.portal",
  "billing.endTrial",
  "billing.switchToYearly",
  "billing.changeTier",
  "billing.claimReferral",
  "cloudComputers.setSize",
];

const hex = (length: number, digit = "a") => digit.repeat(length);
const TOKENS: unknown[] = [
  hex(63),
  hex(64),
  hex(65),
  hex(200),
  hex(201),
  hex(511),
  hex(512),
  hex(513),
  "0123456789abcdefABCDEF".repeat(3),
  `${hex(63)}g`,
  `${hex(64)}\n`,
  ` ${hex(64)}`,
  `${hex(64)} `,
  `${hex(32)}\u00a0${hex(32)}`,
  `${hex(63)}\u0663`,
  `${hex(63)}\uff41`,
  `${hex(64)}\ud800`,
  hex(512, "F"),
  hex(64, "G"),
];

const cases: Array<{ procedure: string; entries: CorpusEntry[] }> = [];

/** The corpus of an optional-object input: no body, then the object corpus. */
function addObject(
  procedure: string,
  base: Record<string, unknown>,
  pools: Record<string, unknown[]>,
  options: { seed: number; pairs?: number; extra?: string[] },
) {
  cases.push({ procedure, entries: objectCorpus(procedure, base, pools, options) });
}

addObject(
  "analytics.screen",
  { screen: "home", surface: "web" },
  {
    screen: [ABSENT, ...SCALARS, ...AnalyticsScreen.options, "HOME", "home ", "plans "],
    surface: [ABSENT, ...SCALARS, ...AnalyticsSurface.options, "Web", "web "],
    planLayout: [ABSENT, ...SCALARS, ...PlanLayoutSchema.options, "CARDS", "card"],
  },
  {
    seed: 31,
    pairs: 200,
    extra: [
      '{"screen":"home","surface":"web","__proto__":1}',
      '{"screen":"home","surface":"web","__proto__":{"x":1}}',
      '{"screen":"home","surface":"web","constructor":1,"toString":2}',
      '{"screen":"home","surface":"web","2":1,"1":2,"b":3}',
      '{"screen":"home","surface":"web","planLayout":"tiers","extra":true}',
      '{"screen":"nope","surface":"web","extra":true}',
      '{"screen":"home","surface":"web","screen":"nope"}',
      '{"__proto__":1}',
      '{"surface":"web","screen":"plans","planLayout":null,"x":null}',
    ],
  },
);

const ASTRAL = "\u{1f600}";
const REFERRAL = [
  ABSENT,
  ...SCALARS,
  ...lengthProbes(64),
  "x".repeat(65),
  "   ",
  "a b",
  ASTRAL.repeat(64),
  ASTRAL.repeat(65),
  "\ud800".repeat(64),
  "\ud800".repeat(65),
];
const CLIENT = [ABSENT, ...SCALARS, "mobile", "Mobile", "web"];
const INTERVAL = [ABSENT, ...SCALARS, ...ByokIntervalSchema.options, "Month", "yearly"];
const TIER = [ABSENT, ...SCALARS, ...ByokTierSchema.options, "Pro", "free"];
const AMOUNT = [
  ABSENT,
  ...SCALARS,
  ...MODEL_CREDIT_AMOUNTS,
  1000,
  50000,
  0,
  -2000,
  2000.5,
  "2000",
  [2000],
  { amountCents: 2000 },
  2 ** 53,
];
const AMOUNT_EXTRA = (rest: string) => [
  `{"amountCents":2000.0${rest}}`,
  `{"amountCents":2e3${rest}}`,
  `{"amountCents":20000.00${rest}}`,
  `{"amountCents":1e400${rest}}`,
  `{"amountCents":-1e400${rest}}`,
  `{"amountCents":-0${rest}}`,
  `{"amountCents":0.2e4${rest}}`,
  `{"amountCents":"\\ud800"${rest}}`,
];

addObject("billing.status", {}, { referralCode: REFERRAL }, { seed: 33, pairs: 40 });
addObject(
  "billing.checkout",
  {},
  { client: CLIENT, interval: INTERVAL, tier: TIER },
  { seed: 35, pairs: 160 },
);
addObject("billing.portal", {}, { client: CLIENT }, { seed: 37, pairs: 40 });
addObject(
  "billing.selectFunding",
  { funding: "byok", client: "mobile" },
  {
    funding: [ABSENT, ...SCALARS, "byok", "credits", "BYOK", "credit"],
    client: CLIENT,
    interval: INTERVAL,
    tier: TIER,
  },
  { seed: 39, pairs: 200 },
);
addObject(
  "billing.purchaseCredits",
  { amountCents: 2000, monthly: true },
  {
    amountCents: AMOUNT,
    monthly: [ABSENT, true, false, "true", 1, 0, null, [], {}, ""],
    client: CLIENT,
  },
  { seed: 41, pairs: 200, extra: AMOUNT_EXTRA(',"monthly":true') },
);
addObject(
  "billing.setMonthlyCredits",
  { amountCents: 3000 },
  { amountCents: AMOUNT },
  { seed: 43, pairs: 40, extra: AMOUNT_EXTRA("") },
);
addObject(
  "billing.changeTier",
  { tier: "pro" },
  { tier: TIER },
  { seed: 45, pairs: 20 },
);
addObject(
  "billing.claimReferral",
  { code: "ABC123" },
  { code: REFERRAL },
  { seed: 47, pairs: 40 },
);
addObject(
  "cloudComputers.setSize",
  { computerId: "computer-1", size: "large" },
  {
    computerId: [ABSENT, ...SCALARS, "x", "  ", "computer-2", ASTRAL],
    size: [ABSENT, ...SCALARS, ...ComputerSizeSchema.options, "Large", "small"],
  },
  { seed: 49, pairs: 80 },
);
addObject(
  "notifications.followWorkActivity",
  {},
  { token: [ABSENT, ...SCALARS, ...TOKENS] },
  { seed: 51, pairs: 60, extra: ['{"token":null,"other":1}', '{"other":1}', `{"token":"${hex(64)}","token":null}`] },
);
addObject(
  "notifications.registerWorkActivityStarts",
  { token: hex(64) },
  { token: [ABSENT, ...SCALARS, ...TOKENS] },
  { seed: 53, pairs: 60, extra: ['{"token":null,"other":1}', `{"token":"${hex(64)}","other":1}`] },
);

/** A shipped handler's answer: its output, or the ORPCError it throws. */
async function outcome(run: () => unknown): Promise<unknown> {
  try {
    const output = await run();
    return { output: JSON.parse(JSON.stringify(output ?? null)) };
  } catch (error: any) {
    if (typeof error?.code !== "string" || typeof error?.status !== "number" || error.defined !== false)
      throw error;
    return { error: { code: error.code, status: error.status, message: error.message } };
  }
}

async function runtimeFixture() {
  const { accountRoutes } = await import("../../api/src/routes/account.ts");
  const { paymentWalletRoutes } = await import("../../api/src/routes/payment-wallet.ts");
  // `authed.<group>.<name>.handler(fn)` is the handler itself: the contract's own input and output
  // parsing is not under test here, only what each handler does on a deployment with no optional service.
  const tree = (): any =>
    new Proxy(
      {},
      { get: (_target, key) => (key === "handler" ? (handler: unknown) => handler : tree()) },
    );
  const context: any = { deps: {}, os: tree(), authed: tree() };
  const account: any = accountRoutes(context);
  const wallet: any = paymentWalletRoutes(context);
  const actor = { userId: "user-1", spaceId: "space-1" };
  const signedIn = { actor, sessionId: "session-1" };
  const token = hex(64);
  const sizes = { computerId: "computer-1", size: "large" };

  const outcomes: Record<string, unknown> = {};
  outcomes["analytics.screen"] = await outcome(() =>
    account.analytics.screen({ context: { actor }, input: { screen: "home", surface: "web" } }),
  );
  outcomes["cloudComputers.list"] = await outcome(() => account.cloudComputers.list({ context: { actor } }));
  for (const procedure of BILLING_PROCEDURES) {
    const [group, name] = procedure.split(".");
    outcomes[procedure] = await outcome(() =>
      account[group][name]({ context: { actor }, input: { ...sizes, funding: "byok", amountCents: 2000, tier: "pro", code: "ABC" } }),
    );
  }
  outcomes["paymentWallet.connect"] = await outcome(() => wallet.paymentWallet.connect({ context: { actor } }));
  // With and without a token, with and without a session: the session check comes first.
  outcomes["notifications.followWorkActivity"] = await outcome(() =>
    account.notifications.followWorkActivity({ context: signedIn, input: { token } }),
  );
  const followBare = await outcome(() => account.notifications.followWorkActivity({ context: signedIn, input: {} }));
  if (JSON.stringify(followBare) !== JSON.stringify(outcomes["notifications.followWorkActivity"]))
    throw new Error("followWorkActivity answers differently with and without a token");
  outcomes["notifications.registerWorkActivityStarts"] = await outcome(() =>
    account.notifications.registerWorkActivityStarts({ context: signedIn, input: { token } }),
  );
  const unauthorized = {
    "notifications.followWorkActivity": await outcome(() =>
      account.notifications.followWorkActivity({ context: { actor }, input: { token } }),
    ),
    "notifications.registerWorkActivityStarts": await outcome(() =>
      account.notifications.registerWorkActivityStarts({ context: { actor }, input: { token } }),
    ),
  };
  const noSessionBare = await outcome(() =>
    account.notifications.followWorkActivity({ context: { actor }, input: {} }),
  );
  if (JSON.stringify(noSessionBare) !== JSON.stringify(unauthorized["notifications.followWorkActivity"]))
    throw new Error("followWorkActivity checks the session after the token");

  return {
    source: "apps/api-go/tools/conditional-fixture.mts",
    outcomes,
    unauthorized,
    screens: [...AnalyticsScreen.options],
    surfaces: [...AnalyticsSurface.options],
    planLayouts: [...PlanLayoutSchema.options],
    intervals: [...ByokIntervalSchema.options],
    tiers: [...ByokTierSchema.options],
    computerSizes: [...ComputerSizeSchema.options],
    creditAmounts: [...MODEL_CREDIT_AMOUNTS],
  };
}

// Sanity: every corpus procedure has an input schema in the contract and ROOT_PROBES (no body,
// null, arrays, ...) are part of each corpus.
for (const group of cases) {
  inputSchema(group.procedure);
  for (const raw of ROOT_PROBES)
    if (!group.entries.some((entry) => entry.raw === raw)) throw new Error(`${group.procedure}: missing probe ${raw}`);
}

if (process.argv[2] === "cases") {
  const lines = ["["];
  cases.forEach((group, index) => {
    lines.push(` {"procedure": ${JSON.stringify(group.procedure)}, "entries": [`);
    group.entries.forEach((entry, position) =>
      lines.push(`  ${JSON.stringify(entry)}${position < group.entries.length - 1 ? "," : ""}`),
    );
    lines.push(` ]}${index < cases.length - 1 ? "," : ""}`);
  });
  lines.push("]");
  process.stdout.write(`${lines.join("\n")}\n`);
} else {
  const runtime = await runtimeFixture();
  const lines = ["{"];
  const entries = Object.entries(runtime);
  entries.forEach(([key, value], index) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      lines.push(` ${JSON.stringify(key)}: {`);
      const inner = Object.entries(value);
      inner.forEach(([name, item], position) =>
        lines.push(`  ${JSON.stringify(name)}: ${JSON.stringify(item)}${position < inner.length - 1 ? "," : ""}`),
      );
      lines.push(` }${index < entries.length - 1 ? "," : ""}`);
    } else {
      lines.push(` ${JSON.stringify(key)}: ${JSON.stringify(value)}${index < entries.length - 1 ? "," : ""}`);
    }
  });
  lines.push("}");
  process.stdout.write(`${lines.join("\n")}\n`);
}
