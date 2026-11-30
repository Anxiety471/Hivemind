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
};

/** The Lane Q procedures that write: the harness waits for their realtime signals. */
export const Q_LEFTOVERS_WRITES: string[] = [
  "trustedLinkSites.trust",
  "memory.disconnectProvider",
  "spaceSettings.setOverride",
];

/** contract.mts's account-and-Space settings seed (model roles, voice, rules, vault rows, overrides). */
type SeedSettings = (config?: {
  bare?: boolean;
  overrides?: string[];
  strayCopy?: boolean;
}) => (seeded: any) => Promise<void>;

export function laneQLeftoversCases(system: System, helpers: { seedSettings: SeedSettings }): Case[] {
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
        provider: "supermemory",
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
