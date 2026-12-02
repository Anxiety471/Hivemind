/**
 * Lane U: `me`, plus the conditional constants (contract-u-constants.mts).
 *
 * `me` is routed `go`: it declines to TypeScript whenever the answer depends on something the Go
 * unit cannot see (an *Unknown environment flag, a billing deployment, a stored address zod
 * refuses), and the harness asserts which with `declines`. The environment the Go child reads is
 * the harness environment, and the TypeScript app reads the same variables through loadEnv, so
 * the configuration-derived fields are compared field for field; the environment permutations
 * (upload limits, mobile app links, DRIVE_URL, nav links, model providers) cannot vary per case
 * here and are covered by internal/config/testdata/me-env.json instead.
 */
import type { Case, Seeded } from "./contract.mts";
import { U_CONSTANT_ROUTES, uConstantCases } from "./contract-u-constants.mts";

type System = any;

/** Route entries for every Lane U procedure; contract.mts spreads them into the route table. */
export const U_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  me: { mode: "go", readOnly: true },
  ...U_CONSTANT_ROUTES,
};

export function laneUCases(system: System): Case[] {
  const cases: Case[] = [];
  const add = (testCase: Case) => cases.push({ ...testCase, name: `u-${testCase.name}` });
  const me = (name: string, seed?: Case["seed"], extra: Partial<Case> = {}) =>
    add({ name: `me-${name}`, procedure: "me", input: undefined, seed, declines: false, ...extra });

  async function credential(seeded: Seeded, id: string, provider: string) {
    const secretId = `${seeded.userId}-${id}-secret`;
    await system.secret.create({
      data: { id: secretId, userId: seeded.userId, spaceId: null, kind: "model", ciphertext: "sealed" },
    });
    const credentialId = `${seeded.userId}-${id}`;
    await system.userModelCredential.create({
      data: { id: credentialId, userId: seeded.userId, provider, label: id, secretId },
    });
    return credentialId;
  }
  const choice = (
    seeded: Seeded,
    provider: string,
    modelId: string,
    credentialId: string | null,
    extra: { position?: number; role?: string } = {},
  ) =>
    system.userModelRoleChoice.create({
      data: {
        userId: seeded.userId,
        role: extra.role ?? "main",
        position: extra.position ?? 0,
        provider,
        modelId,
        thinkingLevel: null,
        credentialId,
      },
    });
  // Deployment settings are not tied to a user, so no per-case reset removes them: every case
  // starts by clearing them.
  const clearSettings = () => system.deploymentSettings.deleteMany({});
  const fresh =
    (seed?: Case["seed"]): Case["seed"] =>
    async (seeded) => {
      await clearSettings();
      await seed?.(seeded);
    };
  const withSettings = (data: Record<string, unknown>, seed?: Case["seed"]): Case["seed"] =>
    async (seeded) => {
      await clearSettings();
      await system.deploymentSettings.create({ data: { id: "default", ...data } });
      await seed?.(seeded);
    };
  const updateUser = (data: Record<string, unknown>) =>
    fresh((seeded) => system.user.update({ where: { id: seeded.userId }, data }));
  const withModel = (provider: string, modelId: string, connect: string | null | false) =>
    async (seeded: Seeded) => {
      const id = connect === false ? null : await credential(seeded, provider, connect ?? provider);
      await choice(seeded, provider, modelId, id);
    };

  // ---- inputs: `me` has none, so any body gives the same answer --------------------------
  me("none", fresh());
  me("empty-object", fresh(), { input: {} });
  me("null", fresh(), { input: null });
  me("string", fresh(), { input: "x" });
  me("array", fresh(), { input: [1] });
  me("unknown-key", fresh(), { input: { a: 1 } });
  me("anonymous", fresh(), { anonymous: true, declines: undefined });
  me("admin", fresh(), { admin: true });

  // ---- account fields ---------------------------------------------------------------------
  me("profile", updateUser({ timezone: "Asia/Singapore", locale: "en-GB", botAvatarSet: "rakazo", name: "Jane Q" }));
  me("avatar-set-unknown", updateUser({ botAvatarSet: "future-set" }));
  me("labs-board", updateUser({ labs: ["board"] }));
  me("labs-all-and-stale", updateUser({ labs: ["data", "doc", "codeFirst", "code", "board", "retired-lab"] }));
  me("labs-unknown-only", updateUser({ labs: ["nope"] }));
  me("unverified-admin-address", updateUser({ email: "contract-admin@example.test", emailVerified: false }));
  me("email-mixed-case-admin", updateUser({ email: "Contract-Admin@Example.test", emailVerified: true }));

  // A stored address zod's `.email()` refuses fails TypeScript's output parse: Go hands the
  // request over rather than answering what TypeScript would not.
  for (const [label, email] of [
    ["double-dot", "a..b@example.test"],
    ["no-tld", "a@b"],
    ["underscore-domain", "a@b_c.test"],
    ["leading-dot", ".a@example.test"],
  ] as const)
    me(`email-refused-${label}`, updateUser({ email }), { declines: true });
  for (const [label, email] of [
    ["plus", "a+tag@example.test"],
    ["apostrophe", "o'brien@example.test"],
    ["subdomain", "a@mail.example.co.uk"],
    ["upper", "A@EXAMPLE.TEST"],
  ] as const)
    me(`email-accepted-${label}`, updateUser({ email }));

  // ---- the main model ---------------------------------------------------------------------
  // A choice served by the member's own connection is the default; one nothing serves leaves
  // the deployment's.
  me("model-connected-pinned", fresh(withModel("anthropic", "claude-haiku-5-5", "anthropic")));
  me("model-connected-by-provider", fresh(async (seeded) => {
    await credential(seeded, "anthropic", "anthropic");
    await choice(seeded, "anthropic", "claude-haiku-5-5", null);
  }));
  me("model-unconnected", fresh(withModel("anthropic", "claude-haiku-5-5", false)));
  me("model-pinned-to-other-provider", fresh(async (seeded) => {
    const id = await credential(seeded, "deepseek", "deepseek");
    await choice(seeded, "anthropic", "claude-haiku-5-5", id);
  }));
  me("model-second-choice-only", fresh(async (seeded) => {
    const id = await credential(seeded, "anthropic", "anthropic");
    await choice(seeded, "anthropic", "claude-haiku-5-5", id, { position: 1 });
  }));
  me("model-other-role-only", fresh(async (seeded) => {
    const id = await credential(seeded, "anthropic", "anthropic");
    await choice(seeded, "anthropic", "claude-haiku-5-5", id, { role: "light" });
  }));
  me("model-compatible-provider", fresh(async (seeded) => {
    await credential(seeded, "compat", "openai-compatible");
    await choice(seeded, "openai-compatible", "custom-model", null);
  }));
  me("model-space-copy", fresh(async (seeded) => {
    const id = await credential(seeded, "anthropic", "anthropic");
    await system.spaceModelRoleChoice.create({
      data: {
        userId: seeded.userId,
        spaceId: seeded.spaces[0],
        role: "main",
        position: 0,
        provider: "anthropic",
        modelId: "claude-haiku-5-5",
        thinkingLevel: null,
        credentialId: id,
      },
    });
  }));

  // ---- deployment settings ------------------------------------------------------------------
  me("settings-default-model", withSettings({ defaultModelProvider: "anthropic", defaultModelId: "claude-sonnet-5" }));
  me("settings-default-provider-only", withSettings({ defaultModelProvider: "anthropic" }));
  me("settings-default-model-only", withSettings({ defaultModelId: "some-model" }));
  me("settings-unusable-model", withSettings({ defaultModelProvider: "anthropic", defaultModelId: "null" }));
  me("settings-blank-provider", withSettings({ defaultModelProvider: "", defaultModelId: "m" }));
  me("settings-member-model-wins", withSettings(
    { defaultModelProvider: "deepseek", defaultModelId: "deepseek-flash" },
    withModel("anthropic", "claude-haiku-5-5", "anthropic"),
  ));
  me("settings-computer-host-this-mac", withSettings({ computerHost: "this-mac" }));
  me("settings-computer-host-docker", withSettings({ computerHost: "docker" }));
  me("settings-computer-host-other", withSettings({ computerHost: "elsewhere" }));
  me("settings-computer-provider", withSettings({ computerProvider: "e2b", computerProviderCipher: "sealed" }));
  me("settings-computer-provider-no-cipher", withSettings({ computerProvider: "e2b" }));
  me("settings-computer-provider-empty-cipher", withSettings({ computerProvider: "e2b", computerProviderCipher: "" }));
  me("settings-model-credits-flag", withSettings({ modelCreditsEnabled: true }));

  // ---- billing and Slack deployments --------------------------------------------------------
  // With billing on, TypeScript reads the funding state (and applies access grants): Go declines.
  me("billing-none", fresh(), { billing: true, declines: true });
  me("billing-admin", fresh(), { billing: true, admin: true, declines: true });
  me("billing-model", fresh(withModel("anthropic", "claude-haiku-5-5", "anthropic")), {
    billing: true,
    declines: true,
  });
  me("billing-anonymous", fresh(), { billing: true, anonymous: true, declines: undefined });
  // Slack installs change nothing `me` reads.
  me("slack-none", fresh(), { slack: true });
  me("slack-admin", fresh(), { slack: true, admin: true });

  cases.push(...uConstantCases());
  return cases;
}
