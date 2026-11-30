/**
 * Lane Q: the procedures that need no new infrastructure.
 *
 *  - constants: capabilities.sourcePresets, memory.providers, and the always-FORBIDDEN handlers
 *    (deployment.get|update, integrationSetup.save, security.events, updater.status|check|apply,
 *    computer.releaseInterrupted). Their input schemas are probed with present `null` on every
 *    optional key, which zod refuses and a hand parser easily lets through.
 *
 * Every procedure is routed `go` below (a case whose procedure is not routed silently compares
 * TypeScript with TypeScript), and the harness asserts the exact served_by:go count per case.
 */
import type { Case } from "./contract.mts";

type System = any;

/**
 * A request body written as JSON text, sent verbatim to both sides. A JavaScript value cannot say
 * `1e400` (it stringifies to null) or carry an own `__proto__` key, and both reach the parsers.
 */
export class RawJSON {
  constructor(readonly text: string) {}
}

/** Route entries for every Lane Q procedure; contract.mts spreads them into the route table. */
export const Q_LEFTOVERS_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "capabilities.sourcePresets": { mode: "go", readOnly: true },
  "memory.providers": { mode: "go", readOnly: true },
  "deployment.get": { mode: "go", readOnly: true },
  "deployment.update": { mode: "go", readOnly: true },
  "integrationSetup.save": { mode: "go", readOnly: true },
  "security.events": { mode: "go", readOnly: true },
  "updater.status": { mode: "go", readOnly: true },
  "updater.check": { mode: "go", readOnly: true },
  "updater.apply": { mode: "go", readOnly: true },
  "computer.releaseInterrupted": { mode: "go", readOnly: true },
  "trustedLinkSites.trust": { mode: "go" },
  "memory.disconnectProvider": { mode: "go" },
  "spaceSettings.setOverride": { mode: "go" },
  "accessGrants.list": { mode: "go", readOnly: true },
  "accessGrants.create": { mode: "go" },
  "accessGrants.revoke": { mode: "go" },
  "messaging.installations.list": { mode: "go", readOnly: true },
};

/** The Lane Q procedures that write: the harness waits for their realtime signals. */
export const Q_LEFTOVERS_WRITES: string[] = [
  "trustedLinkSites.trust",
  "memory.disconnectProvider",
  "spaceSettings.setOverride",
  "accessGrants.create",
  "accessGrants.revoke",
];

/** contract.mts's account-and-Space settings seed (model roles, voice, rules, vault rows, overrides). */
type SeedSettings = (config?: {
  bare?: boolean;
  overrides?: string[];
  strayCopy?: boolean;
}) => (seeded: any) => Promise<void>;

export function laneQLeftoversCases(
  system: System,
  helpers: { seedSettings: SeedSettings; adminEmail: string },
): Case[] {
  const constant = (
    procedure: string,
    name: string,
    input: unknown,
    extra: Partial<Case> = {},
  ): Case => ({ name: `q-${name}`, procedure, input, ...extra });
  const cases: Case[] = [];

  // Constant answers; their inputs are ignored.
  for (const [procedure, name] of [
    ["capabilities.sourcePresets", "source-presets"],
    ["memory.providers", "memory-providers"],
    ["deployment.get", "deployment-get"],
    ["updater.status", "updater-status"],
  ] as const) {
    cases.push(
      constant(procedure, name, undefined),
      constant(procedure, `${name}-ignores-input`, { anything: [1, null] }),
      constant(procedure, `${name}-anonymous`, undefined, { anonymous: true }),
    );
  }

  const bodies = (procedure: string, name: string, inputs: Array<[string, unknown]>) => {
    for (const [label, input] of inputs) cases.push(constant(procedure, `${name}-${label}`, input));
    cases.push(constant(procedure, `${name}-anonymous`, inputs[0]![1], { anonymous: true }));
  };

  bodies("deployment.update", "deployment-update", [
    ["empty", {}],
    ["no-input", undefined],
    ["signups", { signupsEnabled: true }],
    ["allowlist", { signupAllowlist: ["a@example.test", "b"] }],
    ["host-null", { computerHost: null }],
    ["host-docker", { computerHost: "docker" }],
    ["host-bad", { computerHost: "laptop" }],
    ["signups-null", { signupsEnabled: null }],
    ["allowlist-null", { signupAllowlist: null }],
    ["allowlist-item", { signupAllowlist: ["a", 1, null] }],
    ["all-wrong", { signupsEnabled: "yes", signupAllowlist: "a", computerHost: 1 }],
    ["not-an-object", "x"],
  ]);
  bodies("updater.check", "updater-check", [
    ["empty", {}],
    ["no-input", undefined],
    ["fields", { repoUrl: "https://example.test/r.git", branch: "main" }],
    ["repo-null", { repoUrl: null }],
    ["branch-null", { branch: null }],
    ["repo-long", { repoUrl: "x".repeat(401) }],
    ["repo-edge", { repoUrl: "x".repeat(400) }],
    ["branch-long", { branch: "x".repeat(201) }],
    ["types", { repoUrl: 1, branch: [] }],
  ]);
  bodies("updater.apply", "updater-apply", [
    ["empty", {}],
    ["no-input", undefined],
    ["branch-long", { branch: "x".repeat(201) }],
    ["repo-null", { repoUrl: null }],
  ]);
  bodies("integrationSetup.save", "integration-save", [
    ["valid", { provider: "acme-connect", apiKey: " key " }],
    ["provider-only", { provider: "a" }],
    ["no-input", undefined],
    ["empty", {}],
    ["provider-empty", { provider: "" }],
    ["provider-long", { provider: "x".repeat(65) }],
    ["provider-null", { provider: null }],
    ["credential-null", { provider: "a", apiKey: null }],
    ["credential-number", { provider: "a", apiKey: 5, region: false }],
    ["credential-long", { provider: "a", apiKey: "x".repeat(16385) }],
    ["credential-trimmed-edge", { provider: "a", apiKey: ` ${"x".repeat(16384)} ` }],
    // zod's catchall ignores an own __proto__ key, so the answer is the same FORBIDDEN.
    ["proto-key", new RawJSON('{"provider":"a","__proto__":1}')],
    ["proto-key-string", new RawJSON('{"provider":"a","__proto__":"x"}')],
    ["proto-key-object", new RawJSON('{"__proto__":{"x":1},"provider":"a"}')],
    ["proto-key-only", new RawJSON('{"__proto__":1}')],
    ["infinity-credential", new RawJSON('{"provider":"a","apiKey":1e400}')],
    ["negative-infinity-provider", new RawJSON('{"provider":-1e400}')],
    ["infinity-body", new RawJSON("1e400")],
  ]);
  bodies("trustedLinkSites.trust", "trust-infinity", [
    // Overflowing literals read as ±Infinity in JavaScript: zod names the received value.
    ["url", new RawJSON('{"url":1e400}')],
    ["url-negative", new RawJSON('{"url":-1e400}')],
    ["body", new RawJSON("-1e400")],
    ["array-of", new RawJSON("[1e400]")],
  ]);
  bodies("security.events", "security-events", [
    ["empty", {}],
    ["no-input", undefined],
    ["filters", { type: "auth.sign_in", ip: "203.0.113.4", userId: "u", cursor: "c", limit: 10 }],
    ["type-bad", { type: "auth.sign_in.maybe" }],
    ["type-null", { type: null }],
    ["ip-null", { ip: null }],
    ["ip-long", { ip: "x".repeat(65) }],
    ["user-long", { userId: "x".repeat(129) }],
    ["limit-zero", { limit: 0 }],
    ["limit-max", { limit: 500 }],
    ["limit-over", { limit: 501 }],
    ["limit-fraction", { limit: 1.5 }],
    ["limit-string", { limit: "10" }],
    ["limit-null", { limit: null }],
  ]);
  bodies("computer.releaseInterrupted", "release-interrupted", [
    ["valid", { id: "run-1", workersStopped: true }],
    ["no-input", undefined],
    ["workers-false", { id: "run-1", workersStopped: false }],
    ["workers-missing", { id: "run-1" }],
    ["workers-string", { id: "run-1", workersStopped: "true" }],
    ["id-empty", { id: "", workersStopped: true }],
    ["id-null", { id: null, workersStopped: true }],
    ["both-wrong", { id: 5, workersStopped: null }],
  ]);
  cases.push(
    ...trustCases(system),
    ...disconnectCases(system),
    ...setOverrideCases(helpers.seedSettings),
    ...accessGrantCases(system, helpers.adminEmail),
    ...installationCases(system),
  );
  return cases;
}

/** trustedLinkSites.trust: the server names the site (urlSite), inserts it once for the actor. */
function trustCases(system: System): Case[] {
  // The actor already trusts two sites, and another user trusts one of them and one more.
  const seedSites = async (seeded: { userId: string }) => {
    const other = `${seeded.userId}-other`;
    await system.user.create({
      data: { id: other, name: "Other", email: `${other}@example.test`, emailVerified: true },
    });
    for (const site of ["alpha.example", "zeta.example"])
      await system.trustedLinkSite.create({ data: { userId: seeded.userId, site } });
    for (const site of ["alpha.example", "other-only.example"])
      await system.trustedLinkSite.create({ data: { userId: other, site } });
  };
  const trust = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `q-trust-${name}`,
    procedure: "trustedLinkSites.trust",
    input,
    seed: seedSites,
    ...extra,
  });
  const urls: Array<[string, string]> = [
    ["plain", "https://example.com/"],
    ["www", "https://www.example.com/a/b?c=d#e"],
    ["http-port", "http://example.com:8080/"],
    ["subdomains", "https://a.b.c.example.com/"],
    ["multi-label-suffix", "https://www.example.co.uk/"],
    ["private-suffix", "https://someone.github.io/page"],
    ["private-suffix-deep", "https://a.b.someone.github.io/"],
    ["suffix-only", "https://github.io/"],
    ["wildcard-suffix", "https://foo.bar.ck/"],
    ["wildcard-exception", "https://www.ck/"],
    ["localhost", "https://localhost/"],
    ["ipv4", "http://127.0.0.1:3000/x"],
    ["ipv4-short", "http://127.1/"],
    ["ipv4-hex", "http://0x7f.1/"],
    ["ipv6", "https://[::1]/"],
    ["ipv6-full", "http://[2001:db8::ff00:42:8329]:81/"],
    ["uppercase", "HTTPS://WWW.EXAMPLE.COM/"],
    ["trailing-dot", "https://example.com./"],
    ["unicode-host", "https://bücher.example/"],
    ["unicode-suffix", "https://例え.テスト/"],
    ["punycode", "https://xn--bcher-kva.example/"],
    ["userinfo", "https://user:pw@example.com/"],
    ["whitespace", "  \t https://example.com/x \n "],
    ["inner-tab", "https://exam\tple.com/"],
    ["backslashes", "https:\\\\example.com\\path"],
    ["no-slashes", "https:example.com"],
    ["already-trusted", "https://alpha.example/page"],
    ["only-other-trusts", "https://other-only.example/"],
    ["single-label", "https://intranet/"],
    ["numeric-label", "https://1.2.3.example/"],
    ["underscore", "https://_dmarc.example.com/"],
    ["ftp", "ftp://example.com/"],
    ["mailto", "mailto:someone@example.com"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/plain,hello"],
    ["file", "file:///etc/passwd"],
    ["ws", "wss://example.com/socket"],
    ["relative", "/relative/path"],
    ["no-scheme", "example.com"],
    ["words", "not a url"],
    ["blank", "   "],
    ["invalid-host", "https://exa mple.com/"],
    ["invalid-port", "https://example.com:99999/"],
    ["forbidden-host-char", "https://a<b.com/"],
    ["empty-host", "https:///path"],
  ];
  const cases: Case[] = urls.map(([name, url]) => trust(name, { url }));
  cases.push(
    trust("at-limit", { url: `https://example.com/${"a".repeat(8192 - 20)}` }),
    trust("over-limit", { url: `https://example.com/${"a".repeat(8192)}` }),
    trust("empty", { url: "" }),
    trust("missing", {}),
    trust("no-input", undefined),
    trust("null-url", { url: null }),
    trust("number-url", { url: 5 }),
    trust("array-url", { url: ["https://example.com"] }),
    trust("not-an-object", "https://example.com"),
    trust("null-input", null),
    trust("extra-keys", { url: "https://extra.example/", more: 1 }),
    trust("anonymous", { url: "https://example.com/" }, { anonymous: true }),
  );
  return cases;
}

const OLD = new Date("2026-01-02T03:04:05.000Z");

/** memory.disconnectProvider: the Space owner drops the provider configuration and its Secret. */
function disconnectCases(system: System): Case[] {
  const config = async (
    seeded: { userId: string; spaces: string[] },
    spaceIndex: number,
    tag: string,
  ) => {
    const spaceId = seeded.spaces[spaceIndex];
    const secretId = `${seeded.userId}-msec-${tag}`;
    await system.secret.create({
      data: { id: secretId, userId: seeded.userId, spaceId, kind: "memory-provider", ciphertext: `sealed-${tag}` },
    });
    await system.spaceMemoryConfig.create({
      data: {
        id: `${seeded.userId}-mcfg-${tag}`,
        spaceId,
        userId: seeded.userId,
        provider: "acme-connect",
        settings: { baseUrl: "https://memory.example.test", note: 5 },
        secretId,
        defaultMemoryScope: "shared",
        createdAt: OLD,
        updatedAt: OLD,
      },
    });
  };
  const asMember = (seeded: { userId: string; spaces: string[] }, spaceIndex = 0) =>
    system.spaceMember.updateMany({
      where: { spaceId: seeded.spaces[spaceIndex], userId: seeded.userId },
      data: { role: "member" },
    });
  const disconnect = (name: string, extra: Partial<Case>): Case => ({
    name: `q-disconnect-${name}`,
    procedure: "memory.disconnectProvider",
    input: undefined,
    secretAnnouncements: true,
    ...extra,
  });
  return [
    disconnect("owner", { seed: (seeded) => config(seeded, 0, "a") }),
    disconnect("owner-ignores-input", { input: { anything: [1] }, seed: (seeded) => config(seeded, 0, "a") }),
    disconnect("owner-no-config", {}),
    disconnect("owner-second-space", { space: 1, seed: (seeded) => config(seeded, 1, "b") }),
    disconnect("member-refused", {
      seed: async (seeded) => {
        await config(seeded, 0, "a");
        await asMember(seeded);
      },
    }),
    disconnect("member-no-config", { seed: (seeded) => asMember(seeded) }),
    disconnect("other-space-config-untouched", { seed: (seeded) => config(seeded, 1, "b") }),
    disconnect("only-active-space", {
      seed: async (seeded) => {
        await config(seeded, 0, "a");
        await config(seeded, 1, "b");
      },
    }),
    disconnect("anonymous", { anonymous: true, seed: (seeded) => config(seeded, 0, "a") }),
  ];
}

/** spaceSettings.setOverride: starting copies the account's settings, ending drops the Space's copy. */
function setOverrideCases(seedSettings: SeedSettings): Case[] {
  const SETTINGS = ["models", "voice", "confirmations", "credentials"];
  const set = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `q-override-${name}`,
    procedure: "spaceSettings.setOverride",
    input,
    seed: seedSettings(),
    secretAnnouncements: true,
    ...extra,
  });
  const cases: Case[] = [];
  for (const setting of SETTINGS) {
    cases.push(
      set(`${setting}-start`, { setting, enabled: true }),
      set(`${setting}-start-over-stray-copy`, { setting, enabled: true }, { seed: seedSettings({ strayCopy: true }) }),
      set(`${setting}-end`, { setting, enabled: false }, { seed: seedSettings({ overrides: [setting] }) }),
      set(`${setting}-end-with-every-override`, { setting, enabled: false }, {
        seed: seedSettings({ overrides: SETTINGS }),
      }),
      set(`${setting}-end-not-started`, { setting, enabled: false }),
      set(`${setting}-start-already-started`, { setting, enabled: true }, {
        seed: seedSettings({ overrides: [setting] }),
      }),
      set(`${setting}-start-second-space`, { setting, enabled: true }, { space: 1 }),
      set(`${setting}-end-bare`, { setting, enabled: false }, { seed: seedSettings({ bare: true, overrides: [setting] }) }),
      set(`${setting}-start-bare`, { setting, enabled: true }, { seed: seedSettings({ bare: true }) }),
      set(`${setting}-start-extra-keys`, { setting, enabled: true, more: 1 }),
    );
  }
  cases.push(
    set("empty", {}),
    set("no-input", undefined),
    set("not-an-object", "models"),
    set("null-input", null),
    set("setting-missing", { enabled: true }),
    set("enabled-missing", { setting: "models" }),
    set("setting-unknown", { setting: "Models", enabled: true }),
    set("setting-null", { setting: null, enabled: true }),
    set("enabled-null", { setting: "models", enabled: null }),
    set("enabled-string", { setting: "models", enabled: "true" }),
    set("enabled-number", { setting: "models", enabled: 1 }),
    set("both-wrong", { setting: 5, enabled: "no" }),
    set("setting-array", { setting: ["models"], enabled: true }),
    set("anonymous", { setting: "models", enabled: true }, { anonymous: true }),
  );
  return cases;
}

const GRANT_DOMAIN = "@q-grants.example";

/** Every access grant the lane's cases create or seed; reset() clears them, the state reads them. */
export async function laneQReset(system: System) {
  await system.accessGrant.deleteMany({ where: { email: { endsWith: GRANT_DOMAIN } } });
}

/** The grant rows (ids and instants masked: both are random per side, the booleans are the evidence). */
export async function laneQState(system: System, seeded: { userId: string }, procedure?: string) {
  if (!procedure?.startsWith("accessGrants.")) return {};
  const rows = await system.accessGrant.findMany({ where: { email: { endsWith: GRANT_DOMAIN } } });
  const accessGrants = rows
    .map((row: any) => ({
      id: row.id.startsWith(seeded.userId) ? row.id : "<new>",
      email: row.email,
      creditCents: row.creditCents,
      freeMonths: row.freeMonths,
      createdById: row.createdById,
      organizationId: row.organizationId,
      applied: row.appliedAt !== null,
      revoked: row.revokedAt !== null,
    }))
    .sort((left: any, right: any) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return { accessGrants };
}

/** accessGrants.list|create|revoke: operator grants of model credits, behind the admin and credits gates. */
function accessGrantCases(system: System, adminEmail: string): Case[] {
  const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
  const grant = (seeded: { userId: string }, tag: string, data: Record<string, unknown> = {}) =>
    system.accessGrant.create({
      data: {
        id: `${seeded.userId}-g-${tag}`,
        email: `${tag}${GRANT_DOMAIN}`,
        creditCents: 500,
        freeMonths: 0,
        createdAt: at(10),
        ...data,
      },
    });
  const seedGrants = async (seeded: { userId: string; orgId: string }) => {
    await laneQReset(system);
    const other = `${seeded.userId}-other`;
    await system.user.create({
      data: { id: other, name: "Other", email: `${other}@example.test`, emailVerified: true },
    });
    await grant(seeded, "pending", { createdById: seeded.userId, createdAt: at(50) });
    await grant(seeded, "bymember", { createdById: other, creditCents: 0, freeMonths: 3, createdAt: at(40) });
    await grant(seeded, "nocreator", { createdAt: at(30) });
    await grant(seeded, "revoked", { createdById: seeded.userId, revokedAt: at(100), createdAt: at(20) });
    await grant(seeded, "applied", {
      createdById: seeded.userId,
      organizationId: seeded.orgId,
      appliedAt: at(200),
      freeMonths: 2,
      createdAt: at(15),
    });
    await grant(seeded, "claimed", {
      createdById: seeded.userId,
      organizationId: seeded.orgId,
      createdAt: at(12),
    });
  };
  const asAdmin = (extra: Partial<Case> = {}): Partial<Case> => ({ admin: true, billing: true, ...extra });
  const list = (name: string, extra: Partial<Case>): Case => ({
    name: `q-grants-list-${name}`,
    procedure: "accessGrants.list",
    input: undefined,
    seed: seedGrants,
    ...extra,
  });
  const create = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `q-grants-create-${name}`,
    procedure: "accessGrants.create",
    input,
    seed: async () => laneQReset(system),
    ...extra,
  });
  const revoke = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `q-grants-revoke-${name}`,
    procedure: "accessGrants.revoke",
    input,
    seed: seedGrants,
    ...extra,
  });
  const ok = { email: `new${GRANT_DOMAIN}`, creditCents: 500 };
  // An admin address in another case or Unicode form: JavaScript lower-cases U+0130 to "i" + U+0307.
  const asAddress = (address: string, verified = true) => async (seeded: { userId: string }) => {
    await seedGrants(seeded as any);
    await system.user.update({ where: { id: seeded.userId }, data: { email: address, emailVerified: verified } });
  };
  const cases: Case[] = [
    list("admin", asAdmin()),
    list("admin-empty", asAdmin({ seed: async () => laneQReset(system) })),
    list("admin-many", asAdmin({
      seed: async (seeded: any) => {
        await seedGrants(seeded);
        await system.accessGrant.createMany({
          data: Array.from({ length: 210 }, (_, index) => ({
            id: `${seeded.userId}-many-${String(index).padStart(3, "0")}`,
            email: `many${index}${GRANT_DOMAIN}`,
            creditCents: index + 1,
            createdAt: at(1000 + index),
          })),
        });
      },
    })),
    list("not-admin", { billing: true }),
    list("not-admin-credits-off", {}),
    list("admin-credits-off", { admin: true }),
    list("admin-unverified", { billing: true, seed: asAddress(adminEmail, false) }),
    list("admin-uppercase-address", asAdmin({ admin: false, seed: asAddress(adminEmail.toUpperCase()) })),
    list("admin-dotted-capital-i-lookalike", {
      billing: true,
      seed: asAddress(adminEmail.replace("admin", "adm\u0130n")),
    }),
    list("anonymous", { billing: true, anonymous: true }),
    create("valid", ok, asAdmin()),
    create("normalized-address", { email: `  New.Person${GRANT_DOMAIN.toUpperCase()}  `, freeMonths: 3 }, asAdmin()),
    create("both", { email: `both${GRANT_DOMAIN}`, creditCents: 100000, freeMonths: 12 }, asAdmin()),
    create("months-only", { email: `months${GRANT_DOMAIN}`, freeMonths: 1 }, asAdmin()),
    create("zero-and-zero", { email: `zero${GRANT_DOMAIN}`, creditCents: 0, freeMonths: 0 }, asAdmin()),
    create("neither", { email: `none${GRANT_DOMAIN}` }, asAdmin()),
    create("credit-over", { email: `over${GRANT_DOMAIN}`, creditCents: 100001 }, asAdmin()),
    create("months-over", { email: `over${GRANT_DOMAIN}`, freeMonths: 13 }, asAdmin()),
    create("fraction", { email: `frac${GRANT_DOMAIN}`, creditCents: 1.5 }, asAdmin()),
    create("credit-null", { email: `null${GRANT_DOMAIN}`, creditCents: null, freeMonths: 1 }, asAdmin()),
    create("months-null", { email: `null${GRANT_DOMAIN}`, creditCents: 1, freeMonths: null }, asAdmin()),
    create("email-null", { email: null, creditCents: 1 }, asAdmin()),
    create("email-bad", { email: "nope", creditCents: 1 }, asAdmin()),
    create("email-long", { email: `${"a".repeat(250)}@x.co`, creditCents: 1 }, asAdmin()),
    create("email-unicode", { email: `ü${GRANT_DOMAIN}`, creditCents: 1 }, asAdmin()),
    create("email-kelvin-sign", { email: `\u212A${GRANT_DOMAIN}`, creditCents: 1 }, asAdmin()),
    create("empty", {}, asAdmin()),
    create("no-input", undefined, asAdmin()),
    create("extra-keys", { ...ok, more: 1 }, asAdmin()),
    create("not-admin", ok, { billing: true }),
    create("not-admin-invalid-input-first", { email: "nope" }, { billing: true }),
    create("not-admin-credits-off", ok, {}),
    create("admin-credits-off", ok, { admin: true }),
    create("admin-credits-off-invalid-input-first", { email: "nope" }, { admin: true }),
    create("anonymous", ok, { billing: true, anonymous: true }),
    revoke("pending", { id: "__user__-g-pending" }, asAdmin()),
    revoke("by-member", { id: "__user__-g-bymember" }, asAdmin()),
    revoke("already-revoked", { id: "__user__-g-revoked" }, asAdmin()),
    revoke("applied-conflict", { id: "__user__-g-applied" }, asAdmin()),
    revoke("claimed-conflict", { id: "__user__-g-claimed" }, asAdmin()),
    revoke("not-found", { id: "__user__-g-missing" }, asAdmin()),
    revoke("id-empty", { id: "" }, asAdmin()),
    revoke("id-null", { id: null }, asAdmin()),
    revoke("no-input", undefined, asAdmin()),
    revoke("extra-keys", { id: "__user__-g-pending", more: 1 }, asAdmin()),
    revoke("not-admin", { id: "__user__-g-pending" }, { billing: true }),
    revoke("not-admin-credits-off", { id: "__user__-g-pending" }, {}),
    revoke("admin-credits-off", { id: "__user__-g-pending" }, { admin: true }),
    revoke("not-found-not-admin", { id: "__user__-g-missing" }, { billing: true }),
    revoke("anonymous", { id: "__user__-g-pending" }, { billing: true, anonymous: true }),
  ];
  return cases;
}

/** messaging.installations.list: unavailable without Slack workspace installs, else the caller's workspaces. */
function installationCases(system: System): Case[] {
  type Seed = { userId: string; orgId: string; spaces: string[] };
  const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
  const other = (seeded: Seed) => `${seeded.userId}-other`;
  const addPeer = async (seeded: Seed & { orgId: string }, spaceIndexes: number[]) => {
    await system.user.create({
      data: { id: other(seeded), name: "Peer", email: `${other(seeded)}@example.test`, emailVerified: true },
    });
    await system.member.create({
      data: {
        id: `${seeded.orgId}-mq`,
        organizationId: seeded.orgId,
        userId: other(seeded),
        role: "member",
        createdAt: new Date(),
      },
    });
    // Joining the organization adds the member to its default Space (the first); the rest are explicit.
    for (const index of spaceIndexes) {
      const joined = await system.spaceMember.findFirst({
        where: { spaceId: seeded.spaces[index], userId: other(seeded) },
      });
      if (!joined)
        await system.spaceMember.create({
          data: {
            id: `${seeded.userId}-pm${index}`,
            spaceId: seeded.spaces[index],
            organizationId: seeded.orgId,
            userId: other(seeded),
            role: "member",
            createdAt: at(1),
          },
        });
    }
  };
  const bot = (seeded: Seed, tag: string, spaceIndex: number, owner: string, extra: Record<string, unknown> = {}) =>
    system.bot.create({
      data: {
        id: `${seeded.userId}-${tag}`,
        spaceId: seeded.spaces[spaceIndex],
        userId: owner,
        name: `Bot ${tag}`,
        color: "blue",
        ...extra,
      },
    });
  const install = (
    seeded: Seed,
    tag: string,
    spaceIndex: number,
    owner: string,
    botTag: string,
    extra: Record<string, unknown> = {},
  ) =>
    system.messagingInstallation.create({
      data: {
        id: `${seeded.userId}-i-${tag}`,
        provider: "slack",
        workspaceId: `${seeded.userId}-ws-${tag}`,
        workspaceName: `Workspace ${tag}`,
        spaceId: seeded.spaces[spaceIndex],
        userId: owner,
        botId: `${seeded.userId}-${botTag}`,
        ciphertext: "sealed",
        createdAt: at(10),
        ...extra,
      },
    });
  const ownSeed = async (seeded: Seed) => {
    await bot(seeded, "b0", 0, seeded.userId);
    await bot(seeded, "b1", 1, seeded.userId);
    await bot(seeded, "b2", 2, seeded.userId);
    await install(seeded, "late", 0, seeded.userId, "b0", { createdAt: at(30) });
    await install(seeded, "early", 1, seeded.userId, "b1", { createdAt: at(10) });
    await install(seeded, "mid", 0, seeded.userId, "b0", { createdAt: at(20) });
    await install(seeded, "teams", 0, seeded.userId, "b0", { provider: "teams" });
    await install(seeded, "gone-space", 2, seeded.userId, "b2");
    // The caller left the third Space: its workspace is no longer listed.
    await system.spaceMember.deleteMany({ where: { spaceId: seeded.spaces[2], userId: seeded.userId } });
  };
  const peerSeed =
    (config: { spaceIndex?: number; botArchived?: boolean; installerLeft?: boolean; provider?: string; botElsewhere?: boolean } = {}) =>
    async (seeded: Seed) => {
      const spaceIndex = config.spaceIndex ?? 0;
      await addPeer(seeded, [0, 1]);
      await bot(seeded, "pb", config.botElsewhere ? 1 - spaceIndex : spaceIndex, other(seeded), {
        archivedAt: config.botArchived ? at(5) : null,
      });
      await install(seeded, "peer", spaceIndex, other(seeded), "pb", { provider: config.provider ?? "slack" });
      if (config.installerLeft)
        await system.spaceMember.deleteMany({ where: { spaceId: seeded.spaces[spaceIndex], userId: other(seeded) } });
    };
  const list = (name: string, extra: Partial<Case> = {}): Case => ({
    name: `q-installs-${name}`,
    procedure: "messaging.installations.list",
    input: undefined,
    slack: true,
    ...extra,
  });
  return [
    // Without the Slack install variables the surface is unavailable and the database is not read.
    list("unavailable", { slack: false }),
    list("unavailable-with-rows", { slack: false, seed: ownSeed }),
    list("unavailable-anonymous", { slack: false, anonymous: true }),
    list("empty"),
    list("own-ordered-by-creation", { seed: ownSeed }),
    list("own-second-space", { seed: ownSeed, space: 1 }),
    list("input-ignored", { input: { anything: [1] }, seed: ownSeed }),
    list("peer-active-link-available", { seed: peerSeed() }),
    list("peer-other-space-no-link", { seed: peerSeed({ spaceIndex: 1 }) }),
    list("peer-other-space-link-when-active-there", { seed: peerSeed({ spaceIndex: 1 }), space: 1 }),
    list("peer-bot-archived-no-link", { seed: peerSeed({ botArchived: true }) }),
    list("peer-installer-left-no-link", { seed: peerSeed({ installerLeft: true }) }),
    list("peer-bot-elsewhere-no-link", { seed: peerSeed({ botElsewhere: true }) }),
    list("peer-other-provider-no-link", { seed: peerSeed({ provider: "teams" }) }),
    list("own-and-peer", {
      seed: async (seeded: Seed) => {
        await ownSeed(seeded);
        await peerSeed()(seeded);
      },
    }),
    list("anonymous", { anonymous: true }),
  ];
}
