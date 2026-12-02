/**
 * Lane R: the voice reads — voice.status, voice.credentials, voice.catalog, voice.voices.
 *
 * Every procedure is routed `go` below (a case whose procedure is not routed silently compares
 * TypeScript with TypeScript) and the harness asserts the exact `served_by:go` count per case.
 * voice.voices answers `[]` and OpenAI's fixed list itself and hands every other provider (listed
 * through its own HTTP API) back to TypeScript: each case says which with `declines`, and the
 * harness counts the upstream hits.
 *
 * The seeds seal real secrets through the shipped store with the run's test key, so a
 * self-hosted connection's address and a model-connection voice key are read by both sides.
 */
import { EncryptedSecretStore } from "../secrets/secrets.js";
import { CONTRACT_ENCRYPTION_KEY } from "./contract-key.js";
import type { Case, Seeded } from "./harness-types.js";

type System = any;

/** Route entries for every Lane R procedure; contract.mts spreads them into the route table. */
export const R_VOICE_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "voice.status": { mode: "go", readOnly: true },
  "voice.credentials": { mode: "go", readOnly: true },
  "voice.catalog": { mode: "go", readOnly: true },
  "voice.voices": { mode: "go", readOnly: true },
};

const store = new EncryptedSecretStore(CONTRACT_ENCRYPTION_KEY);
const sealContext = {
  operationId: "seed",
  traceId: "seed",
  userId: "seed",
  spaceId: "seed",
  signal: new AbortController().signal,
} as never;

async function seal(recordId: string, plaintext: string): Promise<string> {
  return (await store.put(plaintext, sealContext, { recordId })).ciphertext;
}

const BASE = Date.UTC(2026, 0, 1);
const at = (seconds: number) => new Date(BASE + seconds * 1000);

const MODEL_CONNECTION = JSON.stringify({ kind: "model_connection" });
const compatible = (fields: Record<string, unknown>) =>
  JSON.stringify({ kind: "openai_compatible", ...fields });

type Secret = {
  /** The stored plaintext; omit for the unopenable "sealed" placeholder. */
  plaintext?: string;
  /** Owned by another member: not the connection's own secret. */
  owner?: "other";
  /** Scoped to a Space: not the connection's own secret. */
  spaceId?: "0";
  /** The row is not created at all. */
  missing?: boolean;
};

type Choice = { voiceId?: string; speechModel?: string | null; isDefault?: boolean };

type Connection = {
  id: string;
  provider: string;
  secret?: Secret;
  createdAt?: number;
  updatedAt?: number;
  /** The account copy's choice. */
  account?: Choice;
  /** The Space copy's choice, in Space 0. */
  space?: Choice;
};

function seedConnections(system: System, connections: Connection[], override: boolean) {
  return async (seeded: Seeded) => {
    const user = seeded.userId;
    const other = `${user}-other`;
    if (connections.some((connection) => connection.secret?.owner === "other")) {
      await system.user.create({
        data: { id: other, name: "Other", email: `${other}@example.test`, emailVerified: true },
      });
    }
    for (const connection of connections) {
      const secretId = `${user}-sec-${connection.id}`;
      const secret = connection.secret ?? {};
      if (!secret.missing) {
        await system.secret.create({
          data: {
            id: secretId,
            userId: secret.owner === "other" ? other : user,
            spaceId: secret.spaceId === undefined ? null : seeded.spaces[0],
            // The scope check pins model and voice secrets to the account, so a Space-scoped row
            // is some other kind of secret.
            kind: secret.spaceId === undefined ? "voice" : "mcp",
            ciphertext:
              secret.plaintext === undefined ? "sealed" : await seal(secretId, secret.plaintext),
          },
        });
      }
      const created = at(connection.createdAt ?? 0);
      const updated = at(connection.updatedAt ?? connection.createdAt ?? 0);
      await system.userVoiceCredential.create({
        data: {
          id: `${user}-${connection.id}`,
          userId: user,
          provider: connection.provider,
          secretId,
          createdAt: created,
          updatedAt: updated,
        },
      });
      if (connection.account)
        await system.userVoicePreference.create({
          data: {
            userId: user,
            credentialId: `${user}-${connection.id}`,
            voiceId: connection.account.voiceId ?? "",
            speechModel: connection.account.speechModel ?? null,
            isDefault: connection.account.isDefault ?? false,
            createdAt: created,
            updatedAt: updated,
          },
        });
      if (connection.space)
        await system.spaceVoicePreference.create({
          data: {
            id: `${user}-svp-${connection.id}`,
            spaceId: seeded.spaces[0],
            userId: user,
            credentialId: `${user}-${connection.id}`,
            voiceId: connection.space.voiceId ?? "",
            speechModel: connection.space.speechModel ?? null,
            isDefault: connection.space.isDefault ?? false,
            createdAt: created,
            updatedAt: updated,
          },
        });
    }
    // The member's Space 0 copy of voice: the override row that makes the Space's choices apply.
    if (override)
      await system.spaceSettingOverride.create({
        data: { spaceId: seeded.spaces[0], userId: user, setting: "voice" },
      });
  };
}

export function laneRVoiceCases(system: System): Case[] {
  const cases: Case[] = [];
  const connect = (connections: Connection[], override = false) =>
    seedConnections(system, connections, override);
  const add = (testCase: Case) => cases.push({ ...testCase, name: `r-${testCase.name}` });

  // ---- shared fixtures ----------------------------------------------------
  const hosted: Connection[] = [
    {
      id: "e1",
      provider: "elevenlabs",
      createdAt: 1,
      account: { voiceId: "voice-a", speechModel: "eleven_flash_v2_5", isDefault: true },
    },
    { id: "c1", provider: "cartesia", createdAt: 2, account: { voiceId: "voice-c" } },
    { id: "f1", provider: "fish-audio", createdAt: 3, account: { voiceId: "", speechModel: "s2" } },
  ];
  const both: Connection[] = [
    {
      id: "d1",
      provider: "openai",
      createdAt: 1,
      account: { voiceId: "acct", isDefault: true },
      space: { voiceId: "stale", isDefault: false },
    },
    {
      id: "d2",
      provider: "cartesia",
      createdAt: 2,
      space: { voiceId: "space-voice", isDefault: true },
    },
  ];

  // ---- voice.status -------------------------------------------------------
  const status = (name: string, input: unknown, seed?: Case["seed"], extra: Partial<Case> = {}) =>
    add({ name: `voice-status-${name}`, procedure: "voice.status", input, seed, ...extra });

  status("none", undefined);
  status("none-empty-object", {});
  status("none-null", null);
  status("anonymous", undefined, undefined, { anonymous: true });
  status("stale-space-header", undefined, undefined, { staleSpace: true });
  status("extra-keys", { scope: "account", other: 1 });
  for (const [label, input] of [
    ["scope-bad", { scope: "everywhere" }],
    ["scope-null", { scope: null }],
    ["scope-number", { scope: 1 }],
    ["scope-upper", { scope: "ACCOUNT" }],
    ["scope-array", { scope: ["account"] }],
    ["not-object", "account"],
    ["array", []],
    ["number", 5],
  ] as const)
    status(`input-${label}`, input);

  for (const [label, provider] of [
    ["elevenlabs", "elevenlabs"],
    ["openai", "openai"],
    ["cartesia", "cartesia"],
    ["fish-audio", "fish-audio"],
    ["xai", "xai"],
    ["self-hosted", "openai-compatible"],
    ["scripted", "scripted"],
    ["macos", "macos"],
    ["unknown", "fish"],
    ["inherited-name", "constructor"],
    ["case", "ElevenLabs"],
  ] as const)
    status(
      `default-${label}`,
      undefined,
      connect([{ id: "d1", provider, account: { voiceId: "v-1", isDefault: true } }]),
    );
  status(
    "default-without-voice",
    undefined,
    connect([{ id: "d1", provider: "elevenlabs", account: { voiceId: "", isDefault: true } }]),
  );
  status("default-three-connections", undefined, connect(hosted));
  status(
    "no-default-choice",
    undefined,
    connect([{ id: "d1", provider: "elevenlabs", account: { voiceId: "v", isDefault: false } }]),
  );
  status("connection-without-choice", undefined, connect([{ id: "d1", provider: "elevenlabs" }]));
  status(
    "default-is-the-older-connection",
    undefined,
    connect([
      { id: "old", provider: "openai", createdAt: 1, account: { voiceId: "old", isDefault: true } },
      { id: "new", provider: "elevenlabs", createdAt: 9, account: { voiceId: "new" } },
    ]),
  );
  status(
    "scope-account",
    { scope: "account" },
    connect([{ id: "d1", provider: "openai", account: { voiceId: "acct", isDefault: true } }]),
  );
  status(
    "scope-space-without-copy",
    { scope: "space" },
    connect([{ id: "d1", provider: "openai", account: { voiceId: "acct", isDefault: true } }]),
  );
  status("copies-no-override", undefined, connect(both));
  status("copies-override", undefined, connect(both, true));
  status("copies-override-scope-account", { scope: "account" }, connect(both, true));
  status("copies-override-scope-space", { scope: "space" }, connect(both, true));
  status("copies-no-override-scope-space", { scope: "space" }, connect(both));
  status("copies-override-other-space", undefined, connect(both, true), { space: 1 });
  status("copies-override-other-space-scope-space", { scope: "space" }, connect(both, true), {
    space: 1,
  });
  status(
    "space-choice-empty-voice",
    { scope: "space" },
    connect([{ id: "d1", provider: "xai", space: { voiceId: "", isDefault: true } }], true),
  );
  status(
    "unicode-voice-id",
    undefined,
    connect([
      {
        id: "d1",
        provider: "elevenlabs",
        account: { voiceId: "voix-é-\u{1f600}", isDefault: true },
      },
    ]),
  );

  // ---- voice.credentials --------------------------------------------------
  const credentials = (
    name: string,
    input: unknown,
    seed?: Case["seed"],
    extra: Partial<Case> = {},
  ) =>
    add({
      name: `voice-credentials-${name}`,
      procedure: "voice.credentials",
      input,
      seed,
      ...extra,
    });

  credentials("none", undefined);
  credentials("none-empty-object", {});
  credentials("none-null", null);
  credentials("anonymous", undefined, undefined, { anonymous: true });
  for (const [label, input] of [
    ["scope-bad", { scope: "x" }],
    ["scope-null", { scope: null }],
    ["not-object", "space"],
    ["array", []],
  ] as const)
    credentials(`input-${label}`, input);
  credentials("hosted-three", undefined, connect(hosted));
  credentials("hosted-three-scope-space", { scope: "space" }, connect(hosted));
  credentials("hosted-three-scope-account", { scope: "account" }, connect(hosted));
  credentials("copies-no-override", undefined, connect(both));
  credentials("copies-override", undefined, connect(both, true));
  credentials("copies-override-scope-account", { scope: "account" }, connect(both, true));
  credentials("copies-override-scope-space", { scope: "space" }, connect(both, true));
  credentials("copies-override-other-space", undefined, connect(both, true), { space: 1 });
  credentials(
    "unknown-provider-and-unopenable-secret",
    undefined,
    connect([
      { id: "u1", provider: "fish", createdAt: 1, account: { voiceId: "one", isDefault: true } },
      { id: "u2", provider: "constructor", createdAt: 2 },
    ]),
  );
  credentials(
    "order-newest-update-first",
    undefined,
    connect([
      { id: "o1", provider: "openai", createdAt: 1, updatedAt: 50 },
      { id: "o2", provider: "cartesia", createdAt: 9, updatedAt: 10 },
      { id: "o3", provider: "xai", createdAt: 5, updatedAt: 50 },
      { id: "o4", provider: "elevenlabs", createdAt: 5, updatedAt: 50 },
    ]),
  );
  credentials(
    "order-ties-broken-by-id-descending",
    undefined,
    connect(
      ["a", "c", "b", "B", "_", "10", "9"].map((id) => ({
        id: `t-${id}`,
        provider: "openai",
        createdAt: 4,
        updatedAt: 4,
      })),
    ),
  );
  credentials(
    "speech-model-null-and-set",
    undefined,
    connect([
      {
        id: "s1",
        provider: "elevenlabs",
        createdAt: 1,
        account: { voiceId: "a", speechModel: null },
      },
      {
        id: "s2",
        provider: "fish-audio",
        createdAt: 2,
        account: { voiceId: "b", speechModel: "m" },
      },
      {
        id: "s3",
        provider: "fish-audio",
        createdAt: 3,
        account: { voiceId: "c", speechModel: "" },
      },
    ]),
  );

  // Self-hosted connections: the address and model ids come from the sealed secret.
  const server = (label: string, secret: Secret, input: unknown = undefined) =>
    credentials(
      `self-hosted-${label}`,
      input,
      connect([
        {
          id: "h1",
          provider: "openai-compatible",
          secret,
          account: { voiceId: "kokoro", isDefault: true },
        },
      ]),
    );
  const serverSecret = (fields: Record<string, unknown>): Secret => ({
    plaintext: compatible(fields),
  });
  server("plain", serverSecret({ baseUrl: "http://127.0.0.1:8000" }));
  server(
    "all-fields",
    serverSecret({
      baseUrl: "https://speech.example.test/",
      sttBaseUrl: "https://stt.example.test/v2/",
      apiKey: "k-main",
      sttApiKey: "k-stt",
      ttsModel: "kokoro",
      sttModel: "whisper",
    }),
  );
  server("unreadable-secret", {});
  server("missing-secret-row", { missing: true });
  server("another-members-secret", {
    plaintext: compatible({ baseUrl: "http://a.example.test" }),
    owner: "other",
  });
  server("space-scoped-secret", {
    plaintext: compatible({ baseUrl: "http://a.example.test" }),
    spaceId: "0",
  });
  server("not-json", { plaintext: "plain-key" });
  server("wrong-kind", { plaintext: JSON.stringify({ kind: "api_key", key: "k" }) });
  server("model-connection-marker", { plaintext: MODEL_CONNECTION });
  server("array", { plaintext: "[]" });
  server("no-base-url", serverSecret({}));
  server("base-url-number", serverSecret({ baseUrl: 5 }));
  server("base-url-empty", serverSecret({ baseUrl: "" }));
  server("stt-blank-string", serverSecret({ baseUrl: "http://a.example.test", sttBaseUrl: " " }));
  server("stt-bad-url", serverSecret({ baseUrl: "http://a.example.test", sttBaseUrl: "ftp://x" }));
  server(
    "models-not-strings",
    serverSecret({ baseUrl: "http://a.example.test", ttsModel: 5, sttModel: null }),
  );
  server(
    "models-empty-strings",
    serverSecret({ baseUrl: "http://a.example.test", ttsModel: "", sttModel: "" }),
  );
  server("lone-surrogate-model", {
    plaintext:
      '{"kind":"openai_compatible","baseUrl":"http://a.example.test","ttsModel":"x\\ud800y"}',
  });
  server("lone-surrogate-url", {
    plaintext: '{"kind":"openai_compatible","baseUrl":"http://a.example.test/\\ud800v"}',
  });
  server("scope-space", serverSecret({ baseUrl: "http://a.example.test" }), { scope: "space" });
  // Addresses the WHATWG parser and Go's net/url read differently.
  for (const [label, baseUrl] of [
    ["uppercase-host-and-scheme", "HTTPS://Speech.Example.TEST/V1"],
    ["default-port", "https://speech.example.test:443/v1"],
    ["other-port", "http://speech.example.test:8080"],
    ["short-ipv4", "http://127.1:8000"],
    ["hex-ipv4", "http://0x7f.1:8000/"],
    ["ipv6", "http://[::1]:8000"],
    ["ipv6-expanded", "http://[0:0:0:0:0:0:0:1]/v1"],
    ["idn-host", "http://m\u00fcnchen.example/"],
    ["punycode-host", "http://xn--mnchen-3ya.example/"],
    ["invalid-punycode-host", "http://xn--a/"],
    ["userinfo", "https://user:pw@speech.example.test"],
    ["empty-userinfo", "https://@speech.example.test"],
    ["backslash-path", "https:\\\\speech.example.test\\v1\\"],
    ["dot-segments", "http://a.example.test/x/../y/./v2/"],
    ["encoded-version", "http://a.example.test/%76%31"],
    ["encoded-space", "http://a.example.test/a b/"],
    ["query-and-hash", "http://a.example.test/v1?q=1#frag"],
    ["version-with-letters", "http://a.example.test/v1beta/openai/"],
    ["capital-version", "http://a.example.test/V1"],
    ["unicode-path", "http://a.example.test/caf\u00e9/"],
    ["whitespace", " \thttp://a.example.test/\n"],
    ["no-scheme", "speech.example.test"],
    ["port-too-big", "http://a.example.test:99999"],
    ["file", "file:///etc/hosts"],
  ] as const)
    server(`url-${label}`, serverSecret({ baseUrl }));
  credentials(
    "self-hosted-and-hosted-mixed",
    undefined,
    connect([
      {
        id: "m1",
        provider: "openai-compatible",
        createdAt: 1,
        secret: serverSecret({ baseUrl: "http://a.example.test" }),
        account: { voiceId: "k", isDefault: true },
      },
      { id: "m2", provider: "elevenlabs", createdAt: 2, secret: { plaintext: "key-bare" } },
      { id: "m3", provider: "openai-compatible", createdAt: 3, secret: {} },
    ]),
  );

  // xAI: a key of its own, or the account's model connection.
  const xai = (label: string, secret: Secret, provider = "xai") =>
    credentials(
      `has-key-${label}`,
      undefined,
      connect([{ id: "x1", provider, secret, account: { voiceId: "eve", isDefault: true } }]),
    );
  xai("own-key", { plaintext: "xai-key" });
  xai("model-connection", { plaintext: MODEL_CONNECTION });
  xai("model-connection-padded", { plaintext: ` ${MODEL_CONNECTION}` });
  xai("model-connection-extra-field", {
    plaintext: JSON.stringify({ kind: "model_connection", x: 1 }),
  });
  xai("unreadable-secret", {});
  xai("missing-secret-row", { missing: true });
  xai("another-members-secret", { plaintext: MODEL_CONNECTION, owner: "other" });
  xai("space-scoped-secret", { plaintext: MODEL_CONNECTION, spaceId: "0" });
  xai("marker-on-a-provider-without-the-option", { plaintext: MODEL_CONNECTION }, "openai");
  xai("marker-on-elevenlabs", { plaintext: MODEL_CONNECTION }, "elevenlabs");
  credentials(
    "has-key-xai-twice",
    undefined,
    connect([
      { id: "x1", provider: "xai", createdAt: 1, secret: { plaintext: MODEL_CONNECTION } },
      { id: "x2", provider: "xai", createdAt: 2, secret: { plaintext: "own" } },
    ]),
  );

  // ---- voice.catalog ------------------------------------------------------
  const catalog = (
    name: string,
    seed?: Case["seed"],
    input: unknown = undefined,
    extra: Partial<Case> = {},
  ) => add({ name: `voice-catalog-${name}`, procedure: "voice.catalog", input, seed, ...extra });
  const modelCredential =
    (provider: string, id = "m1", owner?: "other") =>
    async (seeded: Seeded) => {
      const userId = owner === "other" ? `${seeded.userId}-other` : seeded.userId;
      if (owner === "other")
        await system.user.create({
          data: { id: userId, name: "Other", email: `${userId}@example.test`, emailVerified: true },
        });
      const secretId = `${seeded.userId}-msec-${id}`;
      await system.secret.create({
        data: { id: secretId, userId, spaceId: null, kind: "model", ciphertext: "sealed" },
      });
      await system.userModelCredential.create({
        data: { id: `${seeded.userId}-${id}`, userId, provider, label: id, secretId },
      });
    };
  catalog("no-connections");
  catalog("anonymous", undefined, undefined, { anonymous: true });
  catalog("input-ignored", undefined, { anything: [1, null] });
  catalog("input-string", undefined, "x");
  catalog("input-null", undefined, null);
  catalog("stale-space-header", undefined, undefined, { staleSpace: true });
  catalog("xai-connection", modelCredential("xai"));
  catalog("xai-connection-twice", async (seeded) => {
    await modelCredential("xai", "m1")(seeded);
    await modelCredential("xai", "m2")(seeded);
  });
  catalog("openai-connection-only", modelCredential("openai"));
  catalog("xai-lookalike-provider", modelCredential("xai-grok"));
  catalog("xai-uppercase-provider", modelCredential("XAI"));
  catalog("another-members-xai-connection", modelCredential("xai", "m1", "other"));
  catalog("other-space", modelCredential("xai"), undefined, { space: 1 });
  catalog(
    "voice-connections-do-not-count",
    connect([{ id: "x1", provider: "xai", secret: { plaintext: MODEL_CONNECTION } }]),
  );

  // ---- voice.voices -------------------------------------------------------
  const voices = (
    name: string,
    input: unknown,
    seed: Case["seed"] | undefined,
    declines: boolean | undefined,
    extra: Partial<Case> = {},
  ) =>
    add({
      name: `voice-voices-${name}`,
      procedure: "voice.voices",
      input,
      seed,
      declines,
      ...extra,
    });
  const openaiKey: Secret = { plaintext: "sk-test" };
  // Answered here.
  voices("none-default", {}, undefined, false);
  voices("none-named", { provider: "openai" }, undefined, false);
  voices("none-named-unknown", { provider: "nope" }, undefined, true);
  voices("none-empty-provider-means-default", { provider: "" }, undefined, false);
  voices("none-language", { language: "en-US" }, undefined, false);
  voices("none-scope-space", { scope: "space" }, undefined, false);
  voices("none-scope-account", { scope: "account" }, undefined, false);
  voices("anonymous", {}, undefined, undefined, { anonymous: true });
  voices(
    "openai-default",
    {},
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: openaiKey,
        account: { voiceId: "alloy", isDefault: true },
      },
    ]),
    false,
  );
  voices(
    "openai-named",
    { provider: "openai" },
    connect([{ id: "o1", provider: "openai", secret: openaiKey }]),
    false,
  );
  voices(
    "openai-named-newest-of-two",
    { provider: "openai" },
    connect([
      { id: "o1", provider: "openai", createdAt: 1, secret: openaiKey },
      { id: "o2", provider: "openai", createdAt: 2, secret: openaiKey },
    ]),
    false,
  );
  voices(
    "openai-language-is-ignored",
    { provider: "openai", language: "fr" },
    connect([{ id: "o1", provider: "openai", secret: openaiKey }]),
    false,
  );
  voices(
    "openai-named-while-default-is-another-provider",
    { provider: "openai" },
    connect([
      { id: "o1", provider: "openai", createdAt: 1, secret: openaiKey },
      {
        id: "e1",
        provider: "elevenlabs",
        createdAt: 2,
        secret: { plaintext: "k" },
        account: { voiceId: "v", isDefault: true },
      },
    ]),
    false,
  );
  voices(
    "openai-space-copy",
    { scope: "space" },
    connect(
      [
        {
          id: "o1",
          provider: "openai",
          secret: openaiKey,
          space: { voiceId: "v", isDefault: true },
        },
      ],
      true,
    ),
    false,
  );
  const openaiAccountElevenSpace = [
    {
      id: "o1",
      provider: "openai",
      createdAt: 1,
      secret: openaiKey,
      account: { voiceId: "a", isDefault: true },
    },
    {
      id: "e1",
      provider: "elevenlabs",
      createdAt: 2,
      secret: { plaintext: "k" },
      space: { voiceId: "s", isDefault: true },
    },
  ] satisfies Connection[];
  voices("openai-space-override-applies", {}, connect(openaiAccountElevenSpace, true), true);
  voices(
    "openai-account-scope-under-override",
    { scope: "account" },
    connect(openaiAccountElevenSpace, true),
    false,
  );
  voices(
    "default-connection-secret-row-missing",
    {},
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: { missing: true },
        account: { voiceId: "a", isDefault: true },
      },
    ]),
    false,
  );
  voices(
    "named-connection-secret-row-missing",
    { provider: "elevenlabs" },
    connect([{ id: "e1", provider: "elevenlabs", secret: { missing: true } }]),
    true,
  );
  voices(
    "default-connection-secret-is-another-members",
    {},
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: { plaintext: "k", owner: "other" },
        account: { voiceId: "a", isDefault: true },
      },
    ]),
    false,
  );
  voices(
    "default-connection-secret-is-space-scoped",
    {},
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: { plaintext: "k", spaceId: "0" },
        account: { voiceId: "a", isDefault: true },
      },
    ]),
    false,
  );
  voices(
    "named-provider-has-no-connection-while-another-is-default",
    { provider: "cartesia" },
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: openaiKey,
        account: { voiceId: "a", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "no-default-and-no-name",
    {},
    connect([
      {
        id: "o1",
        provider: "openai",
        secret: openaiKey,
        account: { voiceId: "a", isDefault: false },
      },
    ]),
    false,
  );
  // Handed back to TypeScript: a named provider other than OpenAI is declined before the
  // transaction whatever the account holds (the three cases above that name one), the other
  // providers list their voices over their own HTTP API, or the secret cannot be opened and the
  // failure is TypeScript's to word.
  for (const provider of ["OpenAI", "openai ", " openai", "__proto__", "constructor", "toString"])
    voices(
      `named-lookalike-${provider.replace(/[^a-z]/gi, "_")}`,
      { provider },
      connect([
        {
          id: "o1",
          provider: "openai",
          secret: openaiKey,
          account: { voiceId: "a", isDefault: true },
        },
      ]),
      true,
    );
  voices(
    "openai-unopenable-secret",
    {},
    connect([{ id: "o1", provider: "openai", account: { voiceId: "a", isDefault: true } }]),
    true,
  );
  voices(
    "elevenlabs-default-unopenable",
    {},
    connect([{ id: "e1", provider: "elevenlabs", account: { voiceId: "a", isDefault: true } }]),
    true,
  );
  voices(
    "scripted-default",
    {},
    connect([
      {
        id: "s1",
        provider: "scripted",
        secret: { plaintext: "scripted-key" },
        account: { voiceId: "scripted", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "scripted-named",
    { provider: "scripted" },
    connect([{ id: "s1", provider: "scripted", secret: { plaintext: "scripted-key" } }]),
    true,
  );
  voices(
    "macos-default",
    {},
    connect([
      {
        id: "m1",
        provider: "macos",
        secret: { plaintext: "x" },
        account: { voiceId: "Alex", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "unknown-provider-default",
    {},
    connect([
      {
        id: "f1",
        provider: "fish",
        secret: { plaintext: "x" },
        account: { voiceId: "v", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "xai-model-connection-default",
    {},
    connect([
      {
        id: "x1",
        provider: "xai",
        secret: { plaintext: MODEL_CONNECTION },
        account: { voiceId: "eve", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "self-hosted-default",
    {},
    connect([
      {
        id: "h1",
        provider: "openai-compatible",
        secret: { plaintext: compatible({ baseUrl: "http://127.0.0.1:9" }) },
        account: { voiceId: "k", isDefault: true },
      },
    ]),
    true,
  );
  voices(
    "fish-audio-with-language",
    { provider: "fish-audio", language: "en" },
    connect([{ id: "f1", provider: "fish-audio", secret: { plaintext: "x" } }]),
    true,
  );
  // Input refusals and acceptance at the limits.
  for (const [label, input] of [
    ["no-input", undefined],
    ["null", null],
    ["not-object", "openai"],
    ["array", []],
    ["scope-bad", { scope: "x" }],
    ["scope-null", { scope: null }],
    ["provider-number", { provider: 5 }],
    ["provider-null", { provider: null }],
    ["provider-array", { provider: ["openai"] }],
    ["language-number", { language: 1 }],
    ["language-null", { language: null }],
    ["language-too-long", { language: "x".repeat(36) }],
    ["language-at-the-limit", { language: "x".repeat(35) }],
    ["language-emoji-limit", { language: "\u{1f600}".repeat(17) }],
    ["language-emoji-over", { language: "\u{1f600}".repeat(18) }],
    ["everything-wrong", { scope: 1, provider: 2, language: 3 }],
  ] as const)
    voices(`input-${label}`, input, undefined, false);

  // ---- models.credentials: the self-hosted preset label over non-canonical stored addresses ----
  // endpointName normalizes the stored base URL like the voice server does (WHATWG `new URL`, not
  // Go's net/url); a row stored before normalization, restored, or edited by hand carries these.
  const modelUrls = [
    "https://ollama.com/v1",
    "https://ollama.com",
    "HTTPS://OLLAMA.COM",
    "https://ollama.com:443/v1",
    "https://OLLAMA.com/v1",
    "https://ollama.com/%76%31",
    "https://ollama.com/v1%2F",
    "https://@ollama.com/v1",
    "https://ollama.com/v1?x=1",
    "https://ollama.com/v1#f",
    "https://ollama.com\\v1",
    "https://ollama.com/./v1",
    "https://ollama.com//v1",
    "https://ollama.com/a/../v1",
    "https://api.longcat.chat/openai",
    "https://api.longcat.chat/openai/",
    "https://api.longcat.chat:443/openai",
    "https://api.longcat.chat/%6Fpenai/v1",
    "https://api.longcat.chat/openai/v1",
    "https://ollama.com/v1/",
    "https://ollama.com/V1",
    "https://ollama\u3002com/v1",
    "https://ollama\uFF0Ecom/v1",
    "https://ollama.com\t/v1",
    "https://oll\nama.com/v1",
    "https://ollama.com/v1\n",
    "https://ollama.com:/v1",
    "https://ollama.com:0443/v1",
  ];
  modelUrls.forEach((baseUrl, index) => {
    add({
      name: `modelcred-endpoint-${index}`,
      procedure: "models.credentials",
      input: undefined,
      seed: async (seeded) => {
        const secretId = `${seeded.userId}-mc${index}-secret`;
        await system.secret.create({
          data: {
            id: secretId,
            userId: seeded.userId,
            spaceId: null,
            kind: "model",
            ciphertext: await seal(
              secretId,
              JSON.stringify({ kind: "openai_compatible", baseUrl, apiKey: "sk-test-123456" }),
            ),
          },
        });
        await system.userModelCredential.create({
          data: {
            id: `${seeded.userId}-mc${index}`,
            userId: seeded.userId,
            provider: "openai-compatible",
            label: `mc${index}`,
            secretId,
          },
        });
      },
    });
  });
  return cases;
}
