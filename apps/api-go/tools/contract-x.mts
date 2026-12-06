/**
 * Lane X: `autoReview.get`.
 *
 * The procedure answers {mode, enabled, checkerAvailable, skipApprovals}: the member's Auto Review
 * preference as it applies in the Space (or in the copy the request names), and whether a checker
 * can run for them. Go answers it from the member's rows and the environment's startup flags; it
 * declines to TypeScript (`declines: true`, which the harness proves by the upstream bridge seeing
 * exactly one request) in two places:
 *
 *   - the environment names a deployment model that authenticates from the host
 *     (PI_DEFAULT_CREDENTIALS=host, CONTRACT_X_VARIANT=host): TypeScript's answer rests on pi-ai's
 *     table of keyless host credentials, which Go does not carry, so every request is TypeScript's,
 *     refusals of the input included;
 *   - after reading, when hosted model credits would decide the answer for a member who is not a
 *     non-guest member of the Space's organization (a guest of someone's shared Space, paid for by
 *XX
 *
 * checkerAvailable is TypeScript's: with no model of the member's own for the approval purpose the
 * deployment's checker runs on the environment's key or on the member's own connection to its
 * provider; with models of their own, any of them having a connection, the deployment's checker
 * running on the environment's key, or hosted credits for one of their providers (a server key that
 * serves a funded organization's member only for the deployment's own provider, and never when
 * they have a connection of their own for it) make it available.
 *
 * The environment cannot vary per case: TypeScript and the Go child read one environment, so each
 * variant is a run of its own (`CONTRACT_X_VARIANT`), selecting the cases flagged `xVariant`; an
 * unflagged case runs only without a variant. Every variant runs the same suite, built from the
 * variant's facts (what the checker is, whether the environment alone runs it, whether the
 * deployment has a model of its own and for which provider):
 *
 *   (none)     the harness default: AGENT_RUNTIME=scripted, no model keys, no local models: the
 *              checker is openrouter/anthropic/claude-haiku-5.5 and is NOT configured
 *   key        OPENROUTER_API_KEY: the checker is configured, and the deployment has a model on
 *              openrouter, so hosted credits can apply to an openrouter choice
 *   scripted   RAKAZO_AUTO_REVIEW_PROVIDER=scripted: the offline checker, always configured
 *   override   RAKAZO_AUTO_REVIEW_PROVIDER=anthropic and RAKAZO_AUTO_REVIEW_MODEL: a named checker
 *              that nothing configures
 *   local      RAKAZO_LOCAL_MODELS: the checker is a local model, configured
 *   host       PI_DEFAULT_PROVIDER=google PI_DEFAULT_MODEL=gemini-x PI_DEFAULT_CREDENTIALS=host:
 *              Go declines everything
 *
 * Every case pins the status both sides answer with (`push(status, case)`: a request that never
 * resolved cannot pass as another answer) and whether Go answers (`declines: false`, which the
 * harness checks as exactly the expected served_by:go count) or hands over. A case may also pin
 * the answer's fields, derived from the variant's facts, so a suite that compared two equally
 * uninteresting answers would show. Each case seeds what it is about for its own fresh user:
 * preferences, the approval role in the account's copy and the Space's, connections, the
 * organization's credit account, and the member's standing in the organization.
 *
 * Running it needs the usual harness setup (see contract.mts) and, without a built web app
 * (`apps/web/dist/build-id` absent), a BUILD_ID_FILE that does not hold a 14-digit build id, for
 * example a file containing `contract-x-build`: Go sets `X-Rakazo-Build` from a 14-digit id, the
 * in-process TypeScript app has no web build to read it from and does not, so every case would
 * fail on that header. One variant per run: `CONTRACT_X_VARIANT=key CASE_FILTER='^x-' ...`.
 */
import assert from "node:assert/strict";
import type { Case, Seeded } from "./contract.mts";

type System = any;

/** Route entries for the lane; contract.mts spreads them into the route table. */
export const X_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "autoReview.get": { mode: "go", readOnly: true },
};
/** The procedures whose rows laneXState adds to the compared database state. */
export const X_PROCEDURES = new Set(Object.keys(X_ROUTES));

export type XVariant = "" | "key" | "scripted" | "override" | "local" | "host";
const VARIANTS: XVariant[] = ["", "key", "scripted", "override", "local", "host"];

/** The environment each variant sets; every name any variant sets is cleared first. */
const ENVIRONMENTS: Record<XVariant, Record<string, string>> = {
  "": {},
  key: { OPENROUTER_API_KEY: "sk-or-contract-key" },
  scripted: { RAKAZO_AUTO_REVIEW_PROVIDER: "scripted" },
  override: { RAKAZO_AUTO_REVIEW_PROVIDER: "anthropic", RAKAZO_AUTO_REVIEW_MODEL: "claude-checker" },
  local: { RAKAZO_LOCAL_MODELS: "llama3,qwen3" },
  host: { PI_DEFAULT_PROVIDER: "google", PI_DEFAULT_MODEL: "gemini-x", PI_DEFAULT_CREDENTIALS: "host" },
};

// biome-ignore lint/suspicious/noUndeclaredEnvVars: manual harness, not a turbo task
const variant = (process.env.CONTRACT_X_VARIANT ?? "") as XVariant;
if (!VARIANTS.includes(variant))
  throw new Error(`CONTRACT_X_VARIANT must be key, scripted, override, local or host, got ${variant}`);
export const X_VARIANT: XVariant = variant;

for (const environment of Object.values(ENVIRONMENTS)) for (const name of Object.keys(environment)) delete process.env[name];
Object.assign(process.env, ENVIRONMENTS[variant]);

/** What a variant's environment makes of the checker and the deployment's model. */
type Facts = {
  /** The checker the environment names, and whether the environment alone can run it. */
  checkerProvider: string;
  checkerConfigured: boolean;
  /** The deployment has a model of its own, which hosted credits can serve. */
  deploymentConfigured: boolean;
  deploymentProvider: string;
};
const FACTS: Record<XVariant, Facts> = {
  "": { checkerProvider: "openrouter", checkerConfigured: false, deploymentConfigured: false, deploymentProvider: "openrouter" },
  key: { checkerProvider: "openrouter", checkerConfigured: true, deploymentConfigured: true, deploymentProvider: "openrouter" },
  scripted: { checkerProvider: "scripted", checkerConfigured: true, deploymentConfigured: false, deploymentProvider: "openrouter" },
  override: { checkerProvider: "anthropic", checkerConfigured: false, deploymentConfigured: false, deploymentProvider: "openrouter" },
  local: { checkerProvider: "local", checkerConfigured: true, deploymentConfigured: false, deploymentProvider: "openrouter" },
  host: { checkerProvider: "google", checkerConfigured: false, deploymentConfigured: false, deploymentProvider: "google" },
};

/** The rows the lane's cases may not change, compared in addition to the common state. */
export async function laneXState(system: System, seeded: Seeded) {
  const organizations = [seeded.orgId, `${seeded.orgId}-f`];
  const userPreferences = await system.userActionAutoReviewPreference.findMany({
    where: { userId: seeded.userId },
    select: { userId: true, enabled: true, skipApprovals: true, updatedAt: true },
  });
  const spacePreferences = await system.actionAutoReviewPreference.findMany({
    where: { spaceId: { in: seeded.spaces } },
    select: { spaceId: true, userId: true, enabled: true, skipApprovals: true, updatedAt: true },
    orderBy: [{ spaceId: "asc" }, { userId: "asc" }],
  });
  const userRoles = await system.userModelRoleChoice.findMany({
    where: { userId: seeded.userId },
    orderBy: [{ role: "asc" }, { position: "asc" }],
  });
  const spaceRoles = await system.spaceModelRoleChoice.findMany({
    where: { spaceId: { in: seeded.spaces } },
    orderBy: [{ spaceId: "asc" }, { role: "asc" }, { position: "asc" }],
  });
  const credentials = await system.userModelCredential.findMany({
    where: { userId: seeded.userId },
    select: { id: true, provider: true, label: true, secretId: true, supportsImages: true, updatedAt: true },
    orderBy: { id: "asc" },
  });
  const modelPreferences = await system.userModelPreference.findMany({
    where: { userId: seeded.userId },
    select: { credentialId: true, modelId: true, thinkingLevel: true, updatedAt: true },
    orderBy: { credentialId: "asc" },
  });
  const overrides = await system.spaceSettingOverride.findMany({
    where: { spaceId: { in: seeded.spaces } },
    select: { spaceId: true, userId: true, setting: true },
    orderBy: [{ spaceId: "asc" }, { setting: "asc" }],
  });
  const creditAccounts = (
    await system.modelCreditAccount.findMany({
      where: { organizationId: { in: organizations } },
      orderBy: { organizationId: "asc" },
    })
  ).map((account: Record<string, unknown>) => ({
    ...account,
    balanceMicros: String(account.balanceMicros),
    purchaseReadsStarted: String(account.purchaseReadsStarted),
    purchaseReadApplied: String(account.purchaseReadApplied),
  }));
  const members = await system.member.findMany({
    where: { userId: seeded.userId },
    select: { id: true, organizationId: true, role: true },
    orderBy: { id: "asc" },
  });
  return {
    laneXUserPreferences: userPreferences,
    laneXSpacePreferences: spacePreferences,
    laneXUserRoles: userRoles,
    laneXSpaceRoles: spaceRoles,
    laneXCredentials: credentials,
    laneXModelPreferences: modelPreferences,
    laneXOverrides: overrides,
    laneXCreditAccounts: creditAccounts,
    laneXMembers: members,
  };
}

const OLD = new Date(Date.UTC(2020, 0, 1));

/** What a case pins about a 200 answer; `checkerAvailable` may follow from the variant's facts. */
type Expect = {
  mode?: "auto" | "ask" | "never";
  enabled?: boolean;
  skipApprovals?: boolean;
  checkerAvailable?: boolean | ((facts: Facts) => boolean);
};
type Spec = {
  name: string;
  input?: unknown;
  seed?: Case["seed"];
  /** The Space the call is made in: an index of the seeded Spaces. */
  space?: number;
  anonymous?: boolean;
  /** Go hands the call over, in a variant that has no unconditional decline. */
  declines?: boolean;
  expect?: Expect;
};

// The answer's fields in the schema's key order.
const FIELDS = ["mode", "enabled", "checkerAvailable", "skipApprovals"];

export function laneXCases(system: System): Case[] {
  const cases: Case[] = [];

  // ----------------------------------------------- seeds -----------------------------------------------
  const sequence =
    (...seeds: Array<Case["seed"]>): NonNullable<Case["seed"]> =>
    async (seeded) => {
      for (const seed of seeds) await seed?.(seeded);
    };

  /** The member's saved preference in their account's copy. */
  const account = (enabled: boolean, skipApprovals: boolean): Case["seed"] => async (seeded) => {
    await system.userActionAutoReviewPreference.create({ data: { userId: seeded.userId, enabled, skipApprovals } });
  };
  /** The member's saved preference in a Space's copy. */
  const spacePreference =
    (enabled: boolean, skipApprovals: boolean, index = 0): Case["seed"] =>
    async (seeded) => {
      await system.actionAutoReviewPreference.create({
        data: { id: `${seeded.userId}-ap${index}`, spaceId: seeded.spaces[index]!, userId: seeded.userId, enabled, skipApprovals },
      });
    };
  /** The Space keeps its own copy of a setting for the member. */
  const override =
    (setting: "confirmations" | "models", index = 0): Case["seed"] =>
    async (seeded) => {
      await system.spaceSettingOverride.create({
        data: { spaceId: seeded.spaces[index]!, userId: seeded.userId, setting },
      });
    };

  /** A connection of the member's on one provider (the secret row its foreign key needs). */
  const connect =
    (key: string, provider: string, modelId?: string): Case["seed"] =>
    async (seeded) => {
      const secretId = `${seeded.userId}-${key}-secret`;
      await system.secret.create({
        data: { id: secretId, userId: seeded.userId, spaceId: null, kind: "model", ciphertext: "sealed" },
      });
      await system.userModelCredential.create({
        data: { id: `${seeded.userId}-${key}`, userId: seeded.userId, provider, label: key, secretId },
      });
      if (modelId)
        await system.userModelPreference.create({
          data: { userId: seeded.userId, credentialId: `${seeded.userId}-${key}`, modelId },
        });
    };
  /** An approval-purpose model, in the account's copy or in a Space's. */
  const approval =
    (
      position: number,
      provider: string,
      options: { credential?: string; space?: number; role?: string } = {},
    ): Case["seed"] =>
    async (seeded) => {
      const data = {
        userId: seeded.userId,
        role: options.role ?? "approval",
        position,
        provider,
        modelId: `${provider}-m${position}`,
        thinkingLevel: null,
        credentialId: options.credential ? `${seeded.userId}-${options.credential}` : null,
      };
      if (options.space === undefined) await system.userModelRoleChoice.create({ data });
      else await system.spaceModelRoleChoice.create({ data: { ...data, spaceId: seeded.spaces[options.space]! } });
    };

  /** The seeded organization's credit account. */
  const credits =
    (mode: string | null, balanceMicros: number): Case["seed"] =>
    async (seeded) => {
      await system.modelCreditAccount.create({
        data: { organizationId: seeded.orgId, ...(mode === null ? {} : { mode }), balanceMicros: BigInt(balanceMicros) },
      });
    };
  /** The member's standing in the Space's organization. */
  const standing =
    (role: string): Case["seed"] =>
    async (seeded) => {
      await system.member.update({ where: { id: `${seeded.orgId}-m` }, data: { role } });
    };
  const notAMember: Case["seed"] = async (seeded) => {
    await system.member.deleteMany({ where: { organizationId: seeded.orgId, userId: seeded.userId } });
  };
  /**
   * A second organization of the member's, with a credit account when `funding` names one. It is
   * live (the payer of a guest's work) only with a default Space that is not being deleted.
   */
  const second =
    (
      role: string,
      funding?: { mode: string | null; balanceMicros: number },
      space: "default" | "deleting" | "none" = "default",
    ): Case["seed"] =>
    async (seeded) => {
      const organizationId = `${seeded.orgId}-f`;
      await system.organization.create({
        data: { id: organizationId, name: "Second org", slug: `contract-${seeded.userId}-f`, createdAt: new Date() },
      });
      await system.member.create({
        data: { id: `${organizationId}-m`, organizationId, userId: seeded.userId, role, createdAt: OLD },
      });
      if (space !== "none")
        await system.space.create({
          data: {
            id: `${organizationId}-s`,
            organizationId,
            name: "Second org Space",
            isDefault: true,
            ...(space === "deleting" ? { deletingAt: new Date() } : {}),
          },
        });
      if (funding)
        await system.modelCreditAccount.create({
          data: {
            organizationId,
            ...(funding.mode === null ? {} : { mode: funding.mode }),
            balanceMicros: BigInt(funding.balanceMicros),
          },
        });
    };

  // ------------------------------------------- the suite -------------------------------------------
  for (const which of VARIANTS) {
    const facts = FACTS[which];
    const host = which === "host";
    const tag = which || "base";

    /** Pins the status and, for an answer, its shape and the fields the case names. */
    const push = (status: number, spec: Spec) => {
      const name = `x-${tag}-${spec.name}`;
      // A person the Space does not know is refused before any procedure (Go's or TypeScript's) runs.
      const declines = status === 401 ? false : host || (spec.declines ?? false);
      const expected = spec.expect;
      const check: Case["check"] = async ({ result }) => {
        assert.equal(result.status, status, `${name}: status ${JSON.stringify(result.body)}`);
        if (status !== 200) return;
        const body = result.body.json;
        assert.deepEqual(Object.keys(body), FIELDS, `${name}: fields`);
        if (expected?.mode !== undefined) assert.equal(body.mode, expected.mode, `${name}: mode`);
        if (expected?.enabled !== undefined) assert.equal(body.enabled, expected.enabled, `${name}: enabled`);
        if (expected?.skipApprovals !== undefined)
          assert.equal(body.skipApprovals, expected.skipApprovals, `${name}: skipApprovals`);
        if (expected?.checkerAvailable !== undefined) {
          const want =
            typeof expected.checkerAvailable === "function" ? expected.checkerAvailable(facts) : expected.checkerAvailable;
          assert.equal(body.checkerAvailable, want, `${name}: checkerAvailable`);
        }
      };
      cases.push({
        name,
        procedure: "autoReview.get",
        input: spec.input,
        ...(spec.seed ? { seed: spec.seed } : {}),
        ...(spec.space !== undefined ? { space: spec.space } : {}),
        ...(spec.anonymous ? { anonymous: true } : {}),
        declines,
        ...(which ? { xVariant: which } : {}),
        check,
      });
    };

    /** The environment alone decides when the member chose no model: configured, or not. */
    const environment = (f: Facts) => f.checkerConfigured;
    /** The environment runs the checker, or the member's openrouter connection is the checker's provider. */
    const environmentOrOpenrouter = (f: Facts) => f.checkerConfigured || f.checkerProvider === "openrouter";

    // ---- the input ----
    push(200, { name: "input-none", expect: { mode: "auto", enabled: true, skipApprovals: false, checkerAvailable: environment } });
    push(200, { name: "input-empty", input: {}, expect: { mode: "auto", checkerAvailable: environment } });
    push(200, { name: "input-space", input: { scope: "space" }, expect: { mode: "auto", checkerAvailable: environment } });
    push(200, { name: "input-account", input: { scope: "account" }, expect: { mode: "auto", checkerAvailable: environment } });
    push(200, { name: "input-extra-key", input: { scope: "space", extra: 1 }, expect: { mode: "auto" } });
    push(200, { name: "input-extra-key-alone", input: { extra: [1] }, expect: { mode: "auto" } });
    push(200, { name: "input-scope-undefined", input: { scope: undefined }, expect: { mode: "auto" } });
    push(400, { name: "input-null", input: null });
    push(400, { name: "input-string", input: "x" });
    push(400, { name: "input-number", input: 5 });
    push(400, { name: "input-array", input: [] });
    push(400, { name: "input-array-scope", input: [{ scope: "space" }] });
    push(400, { name: "input-scope-all", input: { scope: "all" } });
    push(400, { name: "input-scope-number", input: { scope: 1 } });
    push(400, { name: "input-scope-null", input: { scope: null } });
    push(400, { name: "input-scope-empty", input: { scope: "" } });
    push(400, { name: "input-scope-upper", input: { scope: "Space" } });
    push(400, { name: "input-scope-array", input: { scope: ["space"] } });
    push(400, { name: "input-scope-object", input: { scope: { space: true } } });
    push(401, { name: "anonymous", anonymous: true });
    push(401, { name: "anonymous-scope", input: { scope: "account" }, anonymous: true });
    push(401, { name: "anonymous-invalid", input: { scope: 1 }, anonymous: true });

    // ---- the preference: the account's copy ----
    const combos: Array<[string, boolean, boolean, Expect["mode"]]> = [
      ["auto", true, false, "auto"],
      ["ask", false, false, "ask"],
      ["never", true, true, "never"],
      ["neverdisabled", false, true, "never"],
    ];
    for (const [key, enabled, skipApprovals, mode] of combos) {
      const expect = { mode, enabled, skipApprovals, checkerAvailable: environment };
      push(200, { name: `account-${key}`, seed: account(enabled, skipApprovals), expect });
      push(200, { name: `account-${key}-scope-account`, input: { scope: "account" }, seed: account(enabled, skipApprovals), expect });
      // The Space keeps no copy of its own: the Space's request reads a row that does not exist.
      push(200, {
        name: `account-${key}-scope-space`,
        input: { scope: "space" },
        seed: account(enabled, skipApprovals),
        expect: { mode: "auto", enabled: true, skipApprovals: false },
      });
    }

    // ---- the preference: a Space's copy ----
    for (const [key, enabled, skipApprovals, mode] of combos)
      push(200, {
        name: `space-${key}-scope-space`,
        input: { scope: "space" },
        seed: spacePreference(enabled, skipApprovals),
        expect: { mode, enabled, skipApprovals },
      });
    // The Space's copy and the account's differ: account asks, the Space never asks.
    const differ = (extra: Case["seed"] = undefined) => sequence(account(false, false), spacePreference(true, true), extra);
    push(200, { name: "differ-no-override", seed: differ(), expect: { mode: "ask", enabled: false, skipApprovals: false } });
    push(200, { name: "differ-no-override-account", input: { scope: "account" }, seed: differ(), expect: { mode: "ask" } });
    push(200, { name: "differ-no-override-space", input: { scope: "space" }, seed: differ(), expect: { mode: "never", skipApprovals: true } });
    push(200, { name: "differ-override", seed: differ(override("confirmations")), expect: { mode: "never", skipApprovals: true } });
    push(200, { name: "differ-override-account", input: { scope: "account" }, seed: differ(override("confirmations")), expect: { mode: "ask" } });
    push(200, { name: "differ-override-space", input: { scope: "space" }, seed: differ(override("confirmations")), expect: { mode: "never" } });
    // Another setting's override leaves the preference on the account's copy.
    push(200, { name: "differ-models-override", seed: differ(override("models")), expect: { mode: "ask" } });
    // The Space keeps a copy for the member that was never saved: the defaults apply there.
    push(200, { name: "override-no-copy", seed: sequence(account(false, true), override("confirmations")), expect: { mode: "auto", enabled: true, skipApprovals: false } });
    push(200, { name: "override-no-copy-account", input: { scope: "account" }, seed: sequence(account(false, true), override("confirmations")), expect: { mode: "never" } });
    push(200, { name: "override-copy-only", seed: sequence(spacePreference(false, false), override("confirmations")), expect: { mode: "ask" } });
    push(200, { name: "copy-only-no-override", seed: spacePreference(false, false), expect: { mode: "auto" } });
    push(200, { name: "copy-only-account", input: { scope: "account" }, seed: sequence(spacePreference(false, false), override("confirmations")), expect: { mode: "auto" } });
    // Another Space of the member has its own copy and override.
    const other = sequence(account(true, false), spacePreference(false, true, 1), override("confirmations", 1));
    push(200, { name: "other-space-applies", seed: other, space: 1, expect: { mode: "never", enabled: false } });
    push(200, { name: "other-space-leaves-first", seed: other, expect: { mode: "auto" } });
    push(200, { name: "other-space-account", input: { scope: "account" }, seed: other, space: 1, expect: { mode: "auto" } });
    push(200, { name: "other-space-space", input: { scope: "space" }, seed: other, space: 1, expect: { mode: "never" } });
    push(200, { name: "other-space-copy-no-override", seed: sequence(account(false, false), spacePreference(true, true, 1)), space: 1, expect: { mode: "ask" } });
    push(200, { name: "other-space-first-copy", seed: sequence(spacePreference(true, true, 0), override("confirmations", 0)), space: 1, expect: { mode: "auto" } });

    // ---- the approval role ----
    // With no model of their own the deployment's checker leads: the environment's key runs it, or
    // the member's own connection to the checker's provider.
    push(200, { name: "none-connection-checker", seed: connect("c1", facts.checkerProvider), expect: { checkerAvailable: true } });
    push(200, { name: "none-connection-other", seed: connect("c1", "deepseek"), expect: { checkerAvailable: environment } });
    push(200, { name: "none-connection-azure", seed: connect("c1", "azure"), expect: { checkerAvailable: environment } });
    push(200, {
      name: "none-connection-both",
      seed: sequence(connect("c1", "deepseek"), connect("c2", facts.checkerProvider)),
      expect: { checkerAvailable: true },
    });
    push(200, { name: "none-connection-checker-account", input: { scope: "account" }, seed: connect("c1", facts.checkerProvider), expect: { checkerAvailable: true } });
    push(200, { name: "none-connection-checker-space", input: { scope: "space" }, seed: connect("c1", facts.checkerProvider), expect: { checkerAvailable: true } });
    push(200, { name: "none-connection-preference", seed: connect("c1", facts.checkerProvider, "some-model"), expect: { checkerAvailable: true } });
    push(200, { name: "none-connection-other-preference", seed: connect("c1", "deepseek", "some-model"), expect: { checkerAvailable: environment } });
    // Choices for other purposes are not the approval role.
    push(200, { name: "other-role-main", seed: sequence(approval(0, "openrouter", { role: "main" }), connect("c1", "openrouter")), expect: { checkerAvailable: environmentOrOpenrouter } });
    push(200, { name: "other-role-main-no-connection", seed: approval(0, "anthropic", { role: "main" }), expect: { checkerAvailable: environment } });
    push(200, { name: "other-role-computer-backup", seed: approval(1, "anthropic", { role: "computer" }), expect: { checkerAvailable: environment } });

    // A model of the member's own leads.
    push(200, { name: "own-primary-no-connection", seed: approval(0, "openrouter"), expect: { checkerAvailable: false } });
    push(200, { name: "own-primary-anthropic-no-connection", seed: approval(0, "anthropic"), expect: { checkerAvailable: false } });
    push(200, { name: "own-primary-connection", seed: sequence(connect("c1", "openrouter"), approval(0, "openrouter")), expect: { checkerAvailable: true } });
    push(200, { name: "own-primary-connection-with-preference", seed: sequence(connect("c1", "openrouter", "some-model"), approval(0, "openrouter")), expect: { checkerAvailable: true } });
    push(200, { name: "own-primary-other-provider-connection", seed: sequence(connect("c1", "openrouter"), approval(0, "anthropic")), expect: { checkerAvailable: false } });
    push(200, { name: "own-primary-connection-account", input: { scope: "account" }, seed: sequence(connect("c1", "anthropic"), approval(0, "anthropic")), expect: { checkerAvailable: true } });
    push(200, { name: "own-primary-connection-space", input: { scope: "space" }, seed: sequence(connect("c1", "anthropic"), approval(0, "anthropic")), expect: { checkerAvailable: true } });
    // The primary pinned to a connection of another provider still has that connection.
    push(200, { name: "own-primary-pinned-other-provider", seed: sequence(connect("c1", "openrouter"), approval(0, "anthropic", { credential: "c1" })), expect: { checkerAvailable: true } });
    push(200, { name: "own-primary-pinned-same-provider", seed: sequence(connect("c1", "anthropic"), approval(0, "anthropic", { credential: "c1" })), expect: { checkerAvailable: true } });
    push(200, {
      name: "own-primary-pinned-ignores-provider-match",
      seed: sequence(connect("c1", "openrouter"), connect("c2", "anthropic"), approval(0, "anthropic", { credential: "c1" })),
      expect: { checkerAvailable: true },
    });
    // The deployment's checker also leads when the member's own models are backups only.
    push(200, { name: "backups-only", seed: approval(1, "anthropic"), expect: { checkerAvailable: environment } });
    push(200, { name: "backups-only-connection", seed: sequence(connect("c1", "anthropic"), approval(1, "anthropic")), expect: { checkerAvailable: true } });
    push(200, { name: "backups-only-other-connection", seed: sequence(connect("c1", "openrouter"), approval(1, "anthropic")), expect: { checkerAvailable: environment } });
    push(200, { name: "backups-only-checker-connection", seed: sequence(connect("c1", facts.checkerProvider), approval(1, "deepseek")), expect: { checkerAvailable: environment } });
    push(200, { name: "backups-gap-positions", seed: sequence(connect("c1", "deepseek"), approval(1, "anthropic"), approval(3, "deepseek")), expect: { checkerAvailable: true } });
    push(200, { name: "backups-gap-positions-none", seed: sequence(approval(2, "anthropic"), approval(5, "deepseek")), expect: { checkerAvailable: environment } });
    // Several choices, where only the last has a connection.
    const chain = (...rest: Array<Case["seed"]>) =>
      sequence(approval(0, "anthropic"), approval(1, "deepseek"), approval(2, "openrouter"), ...rest);
    push(200, { name: "chain-last-connection", seed: chain(connect("c1", "openrouter")), expect: { checkerAvailable: true } });
    push(200, { name: "chain-middle-connection", seed: chain(connect("c1", "deepseek")), expect: { checkerAvailable: true } });
    push(200, { name: "chain-first-connection", seed: chain(connect("c1", "anthropic")), expect: { checkerAvailable: true } });
    push(200, { name: "chain-none-connection", seed: chain(connect("c1", "mistral")), expect: { checkerAvailable: false } });
    push(200, { name: "chain-no-connections", seed: chain(), expect: { checkerAvailable: false } });
    push(200, {
      name: "chain-last-pinned",
      seed: sequence(connect("c1", "mistral"), approval(0, "anthropic"), approval(1, "deepseek"), approval(2, "openrouter", { credential: "c1" })),
      expect: { checkerAvailable: true },
    });
    // A connection stored under one of Azure's two provider ids serves a choice under either.
    push(200, { name: "azure-choice-azure-connection-responses", seed: sequence(connect("c1", "azure-openai-responses"), approval(0, "azure")), expect: { checkerAvailable: true } });
    push(200, { name: "azure-choice-responses-connection-azure", seed: sequence(connect("c1", "azure"), approval(0, "azure-openai-responses")), expect: { checkerAvailable: true } });
    push(200, { name: "azure-choice-azure-connection-azure", seed: sequence(connect("c1", "azure"), approval(0, "azure")), expect: { checkerAvailable: true } });
    push(200, { name: "azure-choice-responses-connection-responses", seed: sequence(connect("c1", "azure-openai-responses"), approval(0, "azure-openai-responses")), expect: { checkerAvailable: true } });
    push(200, { name: "azure-choice-azure-other-connection", seed: sequence(connect("c1", "openai"), approval(0, "azure")), expect: { checkerAvailable: false } });
    push(200, { name: "azure-other-choice-azure-connection", seed: sequence(connect("c1", "azure"), approval(0, "anthropic")), expect: { checkerAvailable: false } });
    push(200, { name: "azure-backup", seed: sequence(connect("c1", "azure-openai-responses"), approval(0, "anthropic"), approval(1, "azure")), expect: { checkerAvailable: true } });

    // ---- the account's copy of the role against the Space's ----
    // The account's role has a connection; the Space's has none.
    const accountConnected = (extra: Case["seed"]) =>
      sequence(connect("c1", "anthropic"), approval(0, "anthropic"), approval(0, "deepseek", { space: 0 }), extra);
    push(200, { name: "scope-override-space-copy", seed: accountConnected(override("models")), expect: { checkerAvailable: false } });
    push(200, { name: "scope-override-account-input", input: { scope: "account" }, seed: accountConnected(override("models")), expect: { checkerAvailable: true } });
    push(200, { name: "scope-override-space-input", input: { scope: "space" }, seed: accountConnected(override("models")), expect: { checkerAvailable: false } });
    // The Space has rows but no override: the account's copy applies, whatever scope asks for.
    push(200, { name: "scope-no-override", seed: accountConnected(undefined), expect: { checkerAvailable: true } });
    push(200, { name: "scope-no-override-space-input", input: { scope: "space" }, seed: accountConnected(undefined), expect: { checkerAvailable: true } });
    push(200, { name: "scope-no-override-account-input", input: { scope: "account" }, seed: accountConnected(undefined), expect: { checkerAvailable: true } });
    // The Space's copy has the connection; the account's has none.
    const spaceConnected = (extra: Case["seed"]) =>
      sequence(connect("c1", "anthropic"), approval(0, "deepseek"), approval(0, "anthropic", { space: 0 }), extra);
    push(200, { name: "scope-flip-override", seed: spaceConnected(override("models")), expect: { checkerAvailable: true } });
    push(200, { name: "scope-flip-override-account-input", input: { scope: "account" }, seed: spaceConnected(override("models")), expect: { checkerAvailable: false } });
    push(200, { name: "scope-flip-override-space-input", input: { scope: "space" }, seed: spaceConnected(override("models")), expect: { checkerAvailable: true } });
    push(200, { name: "scope-flip-no-override", seed: spaceConnected(undefined), expect: { checkerAvailable: false } });
    push(200, { name: "scope-flip-no-override-space-input", input: { scope: "space" }, seed: spaceConnected(undefined), expect: { checkerAvailable: false } });
    // The Space's copy of the role is empty: the deployment's checker applies there.
    const spaceEmpty = (extra: Case["seed"]) => sequence(connect("c1", "deepseek"), approval(0, "deepseek"), extra);
    push(200, { name: "scope-empty-space-copy", seed: spaceEmpty(override("models")), expect: { checkerAvailable: environment } });
    push(200, { name: "scope-empty-space-copy-account-input", input: { scope: "account" }, seed: spaceEmpty(override("models")), expect: { checkerAvailable: true } });
    // The Space's copy: backups only.
    push(200, { name: "scope-space-backups-only", seed: sequence(connect("c1", "anthropic"), approval(1, "anthropic", { space: 0 }), override("models")), expect: { checkerAvailable: true } });
    push(200, { name: "scope-space-backups-only-no-connection", seed: sequence(approval(1, "anthropic", { space: 0 }), override("models")), expect: { checkerAvailable: environment } });
    // A Space's own models are the approval role, other purposes' are not.
    push(200, { name: "scope-space-other-role", seed: sequence(connect("c1", "deepseek"), approval(0, "deepseek", { space: 0, role: "main" }), override("models")), expect: { checkerAvailable: environment } });
    // The preference and the role are separate settings with separate overrides.
    push(200, {
      name: "scope-models-override-account-preference",
      seed: sequence(account(false, false), spacePreference(true, true), connect("c1", "anthropic"), approval(0, "anthropic", { space: 0 }), override("models")),
      expect: { mode: "ask", checkerAvailable: true },
    });
    push(200, {
      name: "scope-confirmations-override-account-role",
      seed: sequence(account(false, false), spacePreference(true, true), connect("c1", "anthropic"), approval(0, "anthropic"), override("confirmations")),
      expect: { mode: "never", checkerAvailable: true },
    });
    // Another Space's copy and override.
    push(200, {
      name: "scope-other-space-copy",
      seed: sequence(connect("c1", "anthropic"), approval(0, "deepseek"), approval(0, "anthropic", { space: 1 }), override("models", 1)),
      space: 1,
      expect: { checkerAvailable: true },
    });
    push(200, {
      name: "scope-other-space-copy-leaves-first",
      seed: sequence(connect("c1", "anthropic"), approval(0, "deepseek"), approval(0, "anthropic", { space: 1 }), override("models", 1)),
      expect: { checkerAvailable: false },
    });

    // ---- hosted credits: a server key serves a funded organization's member for its provider ----
    // The member chose a model on openrouter and has no connection. Credits count only where the
    // deployment has a model of its own on that provider.
    const applies = (f: Facts) => f.deploymentConfigured && f.deploymentProvider === "openrouter";
    const chosen = approval(0, "openrouter");
    const funded = (mode: string | null, balanceMicros: number, ...rest: Array<Case["seed"]>) =>
      sequence(chosen, credits(mode, balanceMicros), ...rest);
    push(200, { name: "credits-mode-zero", seed: funded("credits", 0), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-mode-balance", seed: funded("credits", 5_000_000), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-no-mode-balance", seed: funded(null, 5_000_000), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-no-mode-one-micro", seed: funded(null, 1), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-no-mode-zero", seed: funded(null, 0), expect: { checkerAvailable: false } });
    push(200, { name: "credits-no-mode-negative", seed: funded(null, -1_000), expect: { checkerAvailable: false } });
    push(200, { name: "credits-mode-negative", seed: funded("credits", -1_000), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-other-mode-zero", seed: funded("byok", 0), expect: { checkerAvailable: false } });
    push(200, { name: "credits-other-mode-balance", seed: funded("byok", 2_000_000), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-no-account", seed: chosen, expect: { checkerAvailable: false } });
    push(200, { name: "credits-account", input: { scope: "account" }, seed: funded("credits", 0), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-space-input", input: { scope: "space" }, seed: funded("credits", 0), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-other-space", seed: funded("credits", 0), space: 1, expect: { checkerAvailable: applies } });
    push(200, { name: "credits-space-copy", seed: sequence(approval(0, "openrouter", { space: 0 }), override("models"), credits("credits", 0)), expect: { checkerAvailable: applies } });
    push(200, {
      name: "credits-space-copy-account-input",
      input: { scope: "account" },
      seed: sequence(approval(0, "openrouter", { space: 0 }), override("models"), credits("credits", 0)),
      expect: { checkerAvailable: environment },
    });
    // The deployment's checker is the lead: no credit is consulted.
    push(200, { name: "credits-no-choice", seed: credits("credits", 5_000_000), expect: { checkerAvailable: environment } });
    push(200, { name: "credits-backups-only", seed: sequence(approval(1, "openrouter"), credits("credits", 5_000_000)), expect: { checkerAvailable: environment } });
    // A connection of their own takes precedence over the hosted key, and answers on its own.
    push(200, { name: "credits-own-connection", seed: funded("credits", 5_000_000, connect("c1", "openrouter")), expect: { checkerAvailable: true } });
    push(200, { name: "credits-own-connection-other-provider", seed: funded("credits", 0, connect("c1", "anthropic")), expect: { checkerAvailable: applies } });
    // Credits serve only the deployment's provider.
    const choiceOn = (provider: string, ...rest: Array<Case["seed"]>) =>
      sequence(approval(0, provider), credits("credits", 5_000_000), ...rest);
    push(200, { name: "credits-other-provider", seed: choiceOn("anthropic"), expect: { checkerAvailable: false } });
    push(200, { name: "credits-other-provider-deepseek", seed: choiceOn("deepseek"), expect: { checkerAvailable: false } });
    push(200, { name: "credits-azure-choice", seed: choiceOn("azure"), expect: { checkerAvailable: false } });
    push(200, { name: "credits-provider-case", seed: choiceOn("OpenRouter"), expect: { checkerAvailable: false } });
    // Several choices: duplicates of a provider count once, and any funded provider is enough.
    push(200, { name: "credits-backup-openrouter", seed: sequence(approval(0, "anthropic"), approval(1, "openrouter"), credits("credits", 0)), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-primary-openrouter-backup-other", seed: sequence(approval(0, "openrouter"), approval(1, "anthropic"), credits("credits", 0)), expect: { checkerAvailable: applies } });
    push(200, {
      name: "credits-duplicate-providers",
      seed: sequence(approval(0, "anthropic"), approval(1, "openrouter"), approval(2, "anthropic"), approval(3, "openrouter"), credits("credits", 0)),
      expect: { checkerAvailable: applies },
    });
    push(200, {
      name: "credits-duplicate-other-providers",
      seed: sequence(approval(0, "anthropic"), approval(1, "deepseek"), approval(2, "anthropic"), credits("credits", 5_000_000)),
      expect: { checkerAvailable: false },
    });
    push(200, {
      name: "credits-duplicate-openrouter-unfunded",
      seed: sequence(approval(0, "openrouter"), approval(1, "openrouter"), approval(2, "openrouter")),
      expect: { checkerAvailable: false },
    });
    // A funded account of another organization of the member is not the Space's.
    push(200, { name: "credits-second-org-funded", seed: sequence(chosen, second("owner", { mode: "credits", balanceMicros: 5_000_000 })), expect: { checkerAvailable: false } });
    push(200, { name: "credits-second-org-and-own", seed: sequence(chosen, credits("credits", 0), second("owner", { mode: null, balanceMicros: 0 })), expect: { checkerAvailable: applies } });
    // A non-guest membership of any rank is the Space's organization's payer.
    for (const role of ["member", "admin", "owner"])
      push(200, { name: `credits-role-${role}`, seed: funded("credits", 0, standing(role)), expect: { checkerAvailable: applies } });
    // Only the exact role `guest` is a guest: another spelling, or a list holding it, is a member.
    push(200, { name: "credits-role-guest-capitalized", seed: funded("credits", 0, standing("Guest")), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-role-guest-list", seed: funded("credits", 0, standing("guest,member")), expect: { checkerAvailable: applies } });
    push(200, { name: "credits-role-owner-no-account", seed: sequence(chosen, standing("owner")), expect: { checkerAvailable: false } });

    // ---- a member who is not the Space organization's own: the payer is another organization ----
    // TypeScript resolves a guest's payer through organizationForMember; with no organization of
    // their own that is a refusal (an IsolationError), with one it is that organization's credits.
    // Go reads nothing of the sort and hands over exactly when hosted credits would decide.
    const decides = applies(facts);
    const guest = (...rest: Array<Case["seed"]>) => sequence(chosen, credits("credits", 5_000_000), standing("guest"), ...rest);
    push(decides ? 404 : 200, { name: "guest-no-own-org", seed: guest(), declines: decides });
    push(decides ? 404 : 200, { name: "guest-no-own-org-account", input: { scope: "account" }, seed: guest(), declines: decides });
    push(decides ? 404 : 200, { name: "guest-no-own-org-space", input: { scope: "space" }, seed: guest(), declines: decides });
    push(decides ? 404 : 200, { name: "guest-no-own-org-other-space", seed: guest(), space: 1, declines: decides });
    push(decides ? 404 : 200, { name: "guest-unfunded-org", seed: sequence(chosen, standing("guest")), declines: decides });
    push(decides ? 404 : 200, { name: "guest-second-org-member", seed: guest(second("member", { mode: "credits", balanceMicros: 5_000_000 })), declines: decides });
    push(200, {
      name: "guest-second-org-funded",
      seed: guest(second("owner", { mode: "credits", balanceMicros: 5_000_000 })),
      declines: decides,
      expect: { checkerAvailable: applies },
    });
    const fundedSecond = { mode: "credits", balanceMicros: 5_000_000 };
    push(decides ? 404 : 200, { name: "guest-second-org-not-live", seed: guest(second("owner", fundedSecond, "none")), declines: decides });
    push(decides ? 404 : 200, { name: "guest-second-org-deleting", seed: guest(second("owner", fundedSecond, "deleting")), declines: decides });
    push(200, { name: "guest-second-org-owner-list", seed: guest(second("admin,owner", fundedSecond)), declines: decides, expect: { checkerAvailable: applies } });
    push(decides ? 404 : 200, { name: "guest-second-org-admin", seed: guest(second("admin", fundedSecond)), declines: decides });
    push(200, {
      name: "guest-second-org-balance",
      seed: guest(second("owner", { mode: null, balanceMicros: 7_000_000 })),
      declines: decides,
      expect: { checkerAvailable: applies },
    });
    push(200, {
      name: "guest-second-org-unfunded",
      seed: guest(second("owner", { mode: null, balanceMicros: 0 })),
      declines: decides,
      expect: { checkerAvailable: false },
    });
    push(200, { name: "guest-second-org-no-account", seed: guest(second("owner")), declines: decides, expect: { checkerAvailable: false } });
    push(200, {
      name: "guest-second-org-funded-own-connection",
      seed: guest(second("owner", { mode: "credits", balanceMicros: 5_000_000 }), connect("c1", "openrouter")),
      expect: { checkerAvailable: true },
    });
    push(200, {
      name: "guest-second-org-funded-space-copy",
      seed: sequence(approval(0, "openrouter", { space: 0 }), override("models"), standing("guest"), second("owner", { mode: "credits", balanceMicros: 5_000_000 })),
      declines: decides,
      expect: { checkerAvailable: applies },
    });
    push(200, {
      name: "guest-second-org-funded-backup",
      seed: sequence(approval(0, "anthropic"), approval(1, "openrouter"), standing("guest"), second("owner", { mode: "credits", balanceMicros: 5_000_000 })),
      declines: decides,
      expect: { checkerAvailable: applies },
    });
    // No hosted credit is consulted: Go answers.
    push(200, { name: "guest-own-connection", seed: guest(connect("c1", "openrouter")), expect: { checkerAvailable: true } });
    push(200, { name: "guest-other-provider", seed: sequence(approval(0, "anthropic"), credits("credits", 5_000_000), standing("guest")), expect: { checkerAvailable: false } });
    push(200, { name: "guest-no-choice", seed: sequence(credits("credits", 5_000_000), standing("guest")), expect: { checkerAvailable: environment } });
    push(200, { name: "guest-no-choice-connection", seed: sequence(standing("guest"), connect("c1", facts.checkerProvider)), expect: { checkerAvailable: true } });
    push(200, { name: "guest-backups-only", seed: sequence(approval(1, "openrouter"), credits("credits", 5_000_000), standing("guest")), expect: { checkerAvailable: environment } });
    push(200, { name: "guest-preference", seed: sequence(account(false, true), standing("guest")), expect: { mode: "never", checkerAvailable: environment } });
    // A person who is not a member of the Space's organization is refused before the call runs.
    push(401, { name: "no-membership-credits", seed: sequence(chosen, credits("credits", 5_000_000), notAMember) });
    push(401, { name: "no-membership-no-choice", seed: sequence(credits("credits", 5_000_000), notAMember) });
    push(401, { name: "no-membership-other-provider", seed: sequence(approval(0, "anthropic"), credits("credits", 5_000_000), notAMember) });
  }

  // The harness reads a case's name as [a-z0-9]+ for its ids: two names must not collapse into one.
  const ids = new Set<string>();
  for (const testCase of cases) {
    const id = testCase.name.replace(/[^a-z0-9]/g, "");
    assert.ok(!ids.has(id), `${testCase.name}: its id collides with another case`);
    ids.add(id);
  }
  return cases;
}
