/**
 * Emits the fixtures behind the lane R voice procedures (`voice.status`, `voice.credentials`,
 * `voice.catalog`, `voice.voices`; `internal/procedures/voice/testdata/`).
 *
 * TypeScript is the oracle, never a hand copy:
 *
 *  - `voice.json` (the default output, embedded by the gateway): the registry of voice providers in
 *    Settings order with each one's catalog entry as the shipped output schema parses it, the OpenAI
 *    voice list `voice.voices` answers without a network call, the self-hosted defaults, and
 *    the gating matrix — which provider ids `listVoiceCatalog` offers for every combination of the
 *    three inputs that decide it (`AGENT_RUNTIME`, `RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC`, the caller's
 *    private-endpoint flag). `macos` is dropped from the matrix: it depends on the platform
 *    (`/usr/bin/say` on darwin) and the Go side reads that itself.
 *  - `voice-cases.json` (`cases`; test only): `openAiCompatibleVoiceServer` over a corpus of stored
 *    secret plaintexts, and each procedure's real input schema over a seeded corpus.
 *
 *   node_modules/.bin/tsx packages/adapters/src/contracts/voice-fixture.ts > apps/api-go/internal/procedures/voice/testdata/voice.json
 *   node_modules/.bin/tsx packages/adapters/src/contracts/voice-fixture.ts cases > apps/api-go/internal/procedures/voice/testdata/voice-cases.json
 */

import {
  DEFAULT_COMPATIBLE_STT_MODEL,
  DEFAULT_COMPATIBLE_TTS_MODEL,
} from "@rakazo/contracts/models/openai-compatible-ui.js";
import { OPENAI_VOICES } from "../providers/voice/openai/openai-voice.js";
import { openAiCompatibleVoiceServer } from "../providers/voice/openai-compatible/openai-compatible-voice.js";
import { listVoiceCatalog, voiceCatalogEntry } from "../voice/voice-factory.js";
import { MODEL_CONNECTION_VOICE_SECRET } from "../voice/voice-model-connection.js";
import { voiceProviders } from "../voice/voice-providers.js";
import type { CorpusEntry } from "./q-corpus.js";
import { ABSENT, lengthProbes, objectCorpus, outputSchema, SCALARS } from "./q-corpus.js";

const catalogSchema = outputSchema("voice.catalog");
const voicesSchema = outputSchema("voice.voices");

/** The catalog entries as the router's output parse leaves them (key order, no stray keys). */
function parsedCatalog(entries: unknown): unknown {
  return catalogSchema.parse(entries);
}

const ids = Object.keys(voiceProviders);
const providers = ids
  .map((id) => parsedCatalog([voiceCatalogEntry(id)]))
  .map((list) => (list as unknown[])[0]);

// The three inputs that decide which providers Settings lists.
const agentRuntimes: Array<string | undefined> = [
  undefined,
  "scripted",
  "pi",
  "Scripted",
  "",
  "scripted ",
];
const allowPublic: Array<string | undefined> = [undefined, "0", "1", "", "false", "00"];
const allowPrivate: Array<boolean | undefined> = [undefined, true, false];

const matrix: Array<{
  agentRuntime: string | null;
  allowPublic: string | null;
  allowPrivate: boolean | null;
  ids: string[];
}> = [];
const savedRuntime = process.env.AGENT_RUNTIME;
const savedPublic = process.env.RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC;
function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
for (const runtime of agentRuntimes) {
  for (const pub of allowPublic) {
    for (const priv of allowPrivate) {
      setEnv("AGENT_RUNTIME", runtime);
      setEnv("RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC", pub);
      const listed = listVoiceCatalog(priv === undefined ? {} : { allowPrivateEndpoint: priv });
      matrix.push({
        agentRuntime: runtime ?? null,
        allowPublic: pub ?? null,
        allowPrivate: priv ?? null,
        ids: listed.map((entry) => entry.id).filter((id) => id !== "macos"),
      });
    }
  }
}
setEnv("AGENT_RUNTIME", savedRuntime);
setEnv("RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC", savedPublic);

if (process.argv[2] !== "cases") {
  const openaiVoices = voicesSchema.parse(OPENAI_VOICES);
  process.stdout.write(
    `${JSON.stringify(
      {
        providers,
        openaiVoices,
        defaults: {
          ttsModel: DEFAULT_COMPATIBLE_TTS_MODEL,
          sttModel: DEFAULT_COMPATIBLE_STT_MODEL,
        },
        modelConnectionSecret: MODEL_CONNECTION_VOICE_SECRET,
        matrix,
      },
      null,
      1,
    )}\n`,
  );
  process.exit(0);
}

// ---- cases ----------------------------------------------------------------

const baseUrls: string[] = [
  "http://127.0.0.1:8000",
  "http://127.0.0.1:8000/",
  " http://127.0.0.1:8000/ ",
  "\thttp://127.0.0.1:8000\n",
  "https://speech.example.test",
  "https://speech.example.test/",
  "https://speech.example.test///",
  "https://speech.example.test/v1",
  "https://speech.example.test/v1/",
  "https://speech.example.test/v2",
  "https://speech.example.test/v10",
  "https://speech.example.test/v1beta/openai/",
  "https://speech.example.test/v1beta2",
  "https://speech.example.test/V1",
  "https://speech.example.test/v",
  "https://speech.example.test/vx",
  "https://speech.example.test/v1x2",
  "https://speech.example.test/v1_",
  "https://speech.example.test/a/v1/b",
  "https://speech.example.test/a/v1/b/",
  "https://speech.example.test/openai",
  "https://speech.example.test/openai/",
  "https://speech.example.test/api/paas/v4/",
  "https://speech.example.test/v1/some-model",
  "https://speech.example.test/%76%31",
  "https://speech.example.test/v%31",
  "https://speech.example.test/a%2Fb",
  "https://speech.example.test/a b",
  "https://speech.example.test/\u00e9",
  "https://speech.example.test/\u{1f600}",
  "https://speech.example.test/a/./b/../c",
  "https://speech.example.test/..",
  "https://speech.example.test//v1",
  "https://speech.example.test/?q=1",
  "https://speech.example.test/v1?q=1",
  "https://speech.example.test/v1#frag",
  "https://speech.example.test/x?q=/v1",
  "https://speech.example.test:8443",
  "https://speech.example.test:443",
  "http://speech.example.test:80",
  "http://speech.example.test:80/v1",
  "https://speech.example.test:0",
  "https://speech.example.test:65536",
  "https://speech.example.test:99999",
  "https://speech.example.test:abc",
  "HTTPS://SPEECH.EXAMPLE.TEST/V1",
  "Https://Speech.Example.Test/Path",
  "https://user@speech.example.test",
  "https://user:pw@speech.example.test",
  "https://:pw@speech.example.test",
  "https://@speech.example.test",
  "https://:@speech.example.test",
  "ftp://speech.example.test",
  "file:///etc/passwd",
  "javascript:alert(1)",
  "data:text/plain,hi",
  "ws://speech.example.test",
  "speech.example.test",
  "127.0.0.1:8000",
  "localhost:8000",
  "//speech.example.test",
  "/v1",
  "",
  " ",
  "http://",
  "https://",
  "http:/speech.example.test",
  "http:speech.example.test",
  "https:\\\\speech.example.test\\v1",
  "https://speech.example.test\\v1\\",
  "http://[::1]:8000",
  "http://[::1]",
  "http://[::1]:8000/v1",
  "http://[0:0:0:0:0:0:0:1]/",
  "http://[2001:db8::1]:80/",
  "http://[::ffff:1.2.3.4]/",
  "http://[invalid]/",
  "http://127.1/",
  "http://0x7f.1/",
  "http://2130706433/",
  "http://256.1.1.1/",
  "http://1.2.3/",
  "http://1.2.3.4.5/",
  "http://localhost./",
  "http://LOCALHOST/",
  "http://host.docker.internal:8000",
  "http://a_b.example.test/",
  "http://exa mple.test/",
  "http://exa%20mple.test/",
  "http://%65xample.test/",
  "http://example.test%2f/",
  "http://\u00fcnicode.example/",
  "http://m\u00fcnchen.de/v1",
  "http://\u4f8b\u3048.jp/",
  "http://xn--mnchen-3ya.de/",
  "http://xn--/",
  "http://xn--a/",
  "http://a\u200db.example/",
  "http://a\u00adb.example/",
  "http://\uff21\uff22\uff23.example/",
  "http://example.test\u3002/",
  "http://exa\u0000mple.test/",
  "http://example.test/\u0000",
  "http://exa\tmple.test/",
  "http://example.test/a\nb",
  "http://example.test/a\r\nb/v1",
  "http://example.test/ v1",
  "http://example.test/v1 ",
  "http://example.test/%",
  "http://example.test/%zz",
  "http://example.test/%E0%A4%A",
  "http://example.test/a%2e%2e/v1",
  "http://example.test/%2e%2e/v1",
  "http://example.test/.%2e/v1",
  "http://example.test/v1/..",
  "http://example.test/v1/../",
  "http://example.test/v1/.",
  "http://example.test/a/../v1",
  "http://example.test/\\v1",
  "http://example.test/a\\b",
  "http://example.test:80/v1",
  "https://example.test:443/v1",
  "https://example.test:444/v1",
  "http://example.test?x",
  "http://example.test#x",
  "http://example.test/#",
  "http://example.test/?",
  "https://api.example.test/openai/v1/",
  "https://example.test/v1/chat/completions",
  "https://example.test/v3.0",
  "https://example.test/v3-0",
  "https://example.test/api/v1beta",
  "https://example.test/api/v1Beta",
  "https://example.test/API/v1",
  "https://example.test/\u0661",
  "https://example.test/v\u0661",
  "https://example.test/vv1",
  "https://example.test/v01",
  "https://example.test/v1a1",
  "https://example.test/v1/v2",
  "https://example.test/x/",
  "https://example.test/x//",
  "https://example.test/x/?",
  "https://example.test/./",
  "https://example.test/../v1",
  "https://example.test/..%2fv1",
  "blob:https://example.test/uuid",
  "about:blank",
  "http://0/",
  "http://0.0.0.0:8000",
  "http://[::]/",
  "http://[::ffff:7f00:1]/",
];

type Secret = string;
const secrets: Secret[] = [];
const secret = (value: unknown) => JSON.stringify(value);
for (const baseUrl of baseUrls) {
  secrets.push(secret({ kind: "openai_compatible", baseUrl }));
  secrets.push(
    secret({ kind: "openai_compatible", baseUrl: "https://ok.example.test", sttBaseUrl: baseUrl }),
  );
}
const extra: unknown[] = [
  {
    kind: "openai_compatible",
    baseUrl: "https://a.example.test/v1",
    ttsModel: "tts-1",
    sttModel: "whisper-1",
  },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", ttsModel: "", sttModel: "" },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", ttsModel: 5, sttModel: null },
  {
    kind: "openai_compatible",
    baseUrl: "https://a.example.test/v1",
    ttsModel: ["x"],
    sttModel: {},
  },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", ttsModel: "  spaced  " },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", ttsModel: "\u00e9\u{1f600}" },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: "" },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: null },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: 5 },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: false },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: " " },
  {
    kind: "openai_compatible",
    baseUrl: "https://a.example.test/v1",
    sttBaseUrl: "https://stt.example.test",
  },
  {
    kind: "openai_compatible",
    baseUrl: "https://a.example.test/v1",
    sttBaseUrl: "http://[::1]:9000/",
  },
  { kind: "openai_compatible", baseUrl: "https://a.example.test/v1", sttBaseUrl: "ftp://x" },
  {
    kind: "openai_compatible",
    baseUrl: "https://a.example.test/v1",
    apiKey: "secret",
    sttApiKey: "s2",
  },
  { kind: "openai_compatible", baseUrl: 5 },
  { kind: "openai_compatible", baseUrl: null },
  { kind: "openai_compatible", baseUrl: ["https://a.example.test"] },
  { kind: "openai_compatible" },
  { kind: "OPENAI_COMPATIBLE", baseUrl: "https://a.example.test" },
  { kind: "api_key", key: "k" },
  { kind: "model_connection" },
  { kind: "oauth", baseUrl: "https://a.example.test" },
  { baseUrl: "https://a.example.test" },
  {},
  [],
  [{ kind: "openai_compatible", baseUrl: "https://a.example.test" }],
  "openai_compatible",
  5,
  null,
  true,
];
for (const value of extra) secrets.push(secret(value));
secrets.push(
  "",
  " ",
  "not json",
  "sk-plain-key",
  "{",
  "{}",
  "null",
  "[]",
  "\u00ef\u00bb\u00bf{}",
  '\ufeff{"kind":"openai_compatible","baseUrl":"https://a.example.test"}',
  ' {"kind":"openai_compatible","baseUrl":"https://a.example.test"} ',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test","baseUrl":"https://b.example.test"}',
  '{"kind":"nope","kind":"openai_compatible","baseUrl":"https://a.example.test"}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test","__proto__":{"kind":"x"}}',
  '{"__proto__":{"kind":"openai_compatible","baseUrl":"https://a.example.test"}}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test","ttsModel":"\\ud800"}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test/\\ud800"}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test","sttBaseUrl":"https://s.example.test/\\udc00v1"}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test","ttsModel":1e400}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test",}',
  '{"kind":"openai_compatible",\n"baseUrl":"https://a.example.test"}',
  '{"kind":"openai_compatible","baseUrl":"https://a.example.test"} trailing',
  MODEL_CONNECTION_VOICE_SECRET,
);

const serverCases = secrets.map((plaintext) => {
  const server = openAiCompatibleVoiceServer(plaintext);
  return { plaintext, server: server ?? null };
});

const inputs: Array<{ procedure: string; entries: CorpusEntry[] }> = [];
const scopePool = [ABSENT, ...SCALARS, "account", "space", "Account", "SPACE", "all", "account "];
for (const procedure of ["voice.status", "voice.credentials"]) {
  inputs.push({
    procedure,
    entries: objectCorpus(procedure, {}, { scope: scopePool }, { seed: 31, pairs: 40 }),
  });
}
inputs.push({
  procedure: "voice.voices",
  entries: objectCorpus(
    "voice.voices",
    {},
    {
      scope: scopePool,
      provider: [ABSENT, ...SCALARS, "openai", "elevenlabs", "", " ", "openai-compatible", "xai"],
      language: [
        ABSENT,
        ...SCALARS,
        "en",
        "en-US",
        "",
        ...lengthProbes(35),
        "\u{1f600}".repeat(18),
      ],
    },
    { seed: 37, pairs: 160 },
  ),
});

process.stdout.write(`${JSON.stringify({ serverCases, inputs }, null, 1)}\n`);
