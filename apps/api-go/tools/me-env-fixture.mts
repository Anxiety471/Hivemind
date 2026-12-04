/**
 * Emits the environment fixture behind `me` and the Lane U conditional constants
 * (`internal/config/testdata/me-env.json`): what the TypeScript API derives from its environment
 * for every field `me` reports from configuration, and for every switch a conditional constant
 * reads (billing, analytics, the work-activity push key, the payment wallet).
 *
 * TypeScript is the oracle, not a re-derivation: each case runs the shipped `loadEnv` (the same
 * function the API reads process.env with), then the shipped helpers meDto and the constants'
 * handlers read from it (`attachmentMaxBytes`, `fileUploadMaxBytes`, `mcpStdioAvailable`,
 * `stripeBillingConfigFromEnv`, `createProductAnalytics`, `apnsVoipConfig`,
 * `createPaymentWalletProvider`). A case TypeScript refuses to boot on carries its error text: the
 * Go side may answer or decline there (the API is not running), but a case TypeScript boots on
 * must match field for field wherever Go does not declare itself unsure.
 *
 * `providers` lists every model provider TypeScript knows with the three registry fields the
 * deployment model reads, so the Go tables are compared entry by entry.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/me-env-fixture.mts \
 *     > apps/api-go/internal/config/testdata/me-env.json
 */
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  fileUploadMaxBytes,
} from "../../../packages/contracts/src/threads/attachments.ts";
import { mcpStdioAvailable } from "../../../packages/adapters/src/mcp/mcp-transport.ts";
import { createProductAnalytics } from "../../../packages/adapters/src/analytics/product-analytics.ts";
import { apnsVoipConfig } from "../../../packages/adapters/src/calls/apns-voip-config.ts";
import { hostCredentialSource } from "../../../packages/adapters/src/models/deployment-model.ts";
import {
  modelProviderDefinition,
  modelProviders,
} from "../../../packages/adapters/src/models/model-provider-registry.ts";
import { createPaymentWalletProvider } from "../../../packages/adapters/src/payments/payment-wallet-factory.ts";
import { stripeBillingConfigFromEnv } from "../../../packages/adapters/src/providers/billing/stripe/stripe-billing.ts";
import { MeSchema } from "../../../packages/contracts/src/account/me.ts";
import { loadEnv } from "../../api/src/env.ts";

type Env = Record<string, string | undefined>;

const BASE: Env = {
  DATABASE_URL: "postgres://rakazo:rakazo@127.0.0.1:5/rakazo",
  BETTER_AUTH_SECRET: "a".repeat(40),
  ENCRYPTION_KEY: "contract-test-encryption-key-0123456789abcdef",
  WEB_ORIGIN: "http://127.0.0.1:5173",
  SANDBOX_SUPERVISOR_TOKEN: "s".repeat(40),
  SCREEN_PROXY_SECRET: "p".repeat(40),
  NODE_ENV: "test",
};

/** Every case is BASE plus one group of overrides: one variable at a time, then a few combinations. */
const cases: Array<{ name: string; env: Env }> = [];
const add = (name: string, env: Env) => cases.push({ name, env });
const each = (variable: string, values: Array<string | undefined>, extra: Env = {}) => {
  values.forEach((value, index) =>
    add(`${variable}#${index}`, { ...extra, [variable]: value }),
  );
};

add("base", {});
each("MAX_UPLOAD_SIZE_MB", [
  "", " ", "10", "0", "1", "010", " 12 ", "-5", "+5", "1.5", "1e2", "abc", "250", "251", "2000",
  "2001", "4294967296", "4294967295", "9007199254740991", "٣", "5\u00a0", "5\u2028", "\t7\n",
  "99999999999999999999",
]);
for (const upload of [undefined, "300", "3000"])
  each(
    "MAX_FILE_UPLOAD_SIZE_MB",
    ["", " ", "1", "250", "300", "2000", "2001", "0", "-1", "x", "010", " 9 ", "1.0", "99999999999"],
    upload === undefined ? {} : { MAX_UPLOAD_SIZE_MB: upload },
  );
each("MAX_ATTACHMENTS_PER_MESSAGE", [
  "", " ", "1", "4", "100", "101", "0", "00", "007", "+3", "3.0", " 7 ", "x", "-1", "١", "1e1",
]);
each("MOBILE_APP_ANDROID_URL", [
  "", " ", "https://example.test/app.apk", "  https://example.test/a b  ", "http://example.test/a",
  "https://user:pw@example.test/a", "https://user@example.test/a", "/relative", "//host/x", "ftp://x.test",
  `https://example.test/${"a".repeat(2040)}`, `https://example.test/${"a".repeat(2000)}`, "https://",
  "HTTPS://EXAMPLE.TEST/A", "https://example.test:443/p", "https://exämple.test/", "not a url",
]);
each("MOBILE_APP_IOS_URL", [
  "", "https://apps.apple.com/app/id1", "http://x.test", "javascript:alert(1)", " https://x.test/ ",
]);
each("MOBILE_APP_ANDROID_FILE", ["", " ", "/var/lib/rakazo/app.apk", "x"]);
add("mobile-both", {
  MOBILE_APP_ANDROID_URL: "https://example.test/a.apk",
  MOBILE_APP_IOS_URL: "https://example.test/i",
  MOBILE_APP_ANDROID_FILE: "/var/lib/rakazo/app.apk",
});
each("DRIVE_URL", [
  "", " ", "https://drive.example.test", "https://drive.example.test/", "https://drive.example.test/x",
  "http://drive.example.test", "http://127.0.0.1:8080", "http://10.1.2.3", "http://localhost:3000",
  "http://192.168.0.5", "http://[::1]:3000", "https://user@drive.example.test", "https://d.test?x=1",
  "https://d.test#f", "ftp://d.test", "drive.example.test", "https://D.EXAMPLE.test", "https://d.test:443",
  "https://d.test, https://e.test", "http://172.16.0.1", "http://172.32.0.1", "https://[::1]",
]);
each("WEB_ORIGIN", [
  "http://127.0.0.1:5173/", "http://127.0.0.1:5173///", "https://Bots.Bocchi.Trade", "https://bots.bocchi.trade:443",
  "https://x.test/path/", " https://x.test ", "http://localhost:5173", "ftp://x.test", "x.test",
], { DRIVE_URL: "https://drive.example.test" });
each("RAKAZO_NAV_LINKS", [
  "", " ", "[]", "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/x\"}]",
  "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/x\",\"trusted\":true}]",
  "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/x\"},{\"id\":\"a\",\"label\":\"B\",\"path\":\"/y\"}]",
  "[{\"id\":\"A\",\"label\":\"A\",\"path\":\"/x\"}]", "[{\"id\":\"a\",\"label\":\"\",\"path\":\"/x\"}]",
  "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/api/x\"}]", "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"x\"}]",
  "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/x?y=1\"}]", "{}", "not json", "[1]",
  "[{\"id\":\"a\",\"label\":\"A\",\"path\":\"/x\",\"extra\":1}]",
  "[{\"id\":\"a\",\"label\":\" A \",\"path\":\"/x\"}]",
]);
each("ANALYTICS_PROVIDER", ["", " ", "none", "NONE", " none", "none ", "emulator", "posthog", "x", "0"]);
add("analytics-posthog-complete", {
  ANALYTICS_PROVIDER: "posthog",
  ANALYTICS_KEY: "k",
  ANALYTICS_PSEUDONYM_SECRET: "s",
});
add("analytics-emulator-production", { ANALYTICS_PROVIDER: "emulator", NODE_ENV: "production" });
each("APNS_VOIP_KEY_ID", ["", " ", "K"]);
each("APNS_VOIP_TEAM_ID", ["", "T"]);
each("APNS_VOIP_PRIVATE_KEY", ["", "P"]);
add("apns-complete", { APNS_VOIP_KEY_ID: "K", APNS_VOIP_TEAM_ID: "T", APNS_VOIP_PRIVATE_KEY: "P" });
add("apns-bad-env", {
  APNS_VOIP_KEY_ID: "K",
  APNS_VOIP_TEAM_ID: "T",
  APNS_VOIP_PRIVATE_KEY: "P",
  APNS_VOIP_ENVIRONMENT: "staging",
});
each("PAYMENT_WALLET_PROVIDER", ["", " ", "none", "link", "LINK", " Link ", "emulator", "Emulator", "x", "stripe"]);
each("STRIPE_SECRET_KEY", ["", " ", "sk"]);
each("STRIPE_WEBHOOK_SECRET", ["", "wh"]);
each("STRIPE_PRICE_ID", ["", " ", "price"]);
add("stripe-complete", { STRIPE_SECRET_KEY: "sk", STRIPE_WEBHOOK_SECRET: "wh" });
add("stripe-complete-price", {
  STRIPE_SECRET_KEY: "sk",
  STRIPE_WEBHOOK_SECRET: "wh",
  STRIPE_PRICE_ID: "price",
});
each("BILLING_EMULATOR", ["", "true", "TRUE", "1", "false"]);
add("billing-emulator-production", { BILLING_EMULATOR: "true", NODE_ENV: "production" });
add("billing-emulator-remote-host", { BILLING_EMULATOR: "true", API_HOST: "0.0.0.0" });
add("billing-emulator-ipv6-loopback", { BILLING_EMULATOR: "true", API_HOST: "::1" });
add("billing-emulator-stripe", {
  BILLING_EMULATOR: "true",
  STRIPE_SECRET_KEY: "sk",
  STRIPE_WEBHOOK_SECRET: "wh",
});
each("SANDBOX_PROVIDER", [
  "", " ", "docker", "fake", "desktop", "none", "NONE", "e2b", "daytona", "kubernetes", "local-vm",
  "incus", "boat", "railway", "wuying", "x", " docker ", "Docker", "createos", "novita", "boxd", "instabox",
]);
add("sandbox-unset", { SANDBOX_PROVIDER: undefined });
add("sandbox-e2b-keyed", { SANDBOX_PROVIDER: "e2b", E2B_API_KEY: "k" });
add("sandbox-daytona-keyed", { SANDBOX_PROVIDER: "daytona", DAYTONA_API_KEY: "k" });
add("sandbox-docker-production", { SANDBOX_PROVIDER: "docker", NODE_ENV: "production" });
add("sandbox-docker-production-token", {
  SANDBOX_PROVIDER: "docker",
  NODE_ENV: "production",
  SANDBOX_SUPERVISOR_TOKEN: "t".repeat(40),
});
each("COMPUTER_SETTINGS_ENABLED", ["", "true", "TRUE", "1", " true"]);
each("RAKAZO_DESKTOP_STACK_TOKEN", ["", " ", "tok", " tok "]);
each("AGENT_RUNTIME", ["", " ", "pi", "scripted", "Scripted", "x"]);
add("agent-runtime-unset", { AGENT_RUNTIME: undefined });
each("MCP_STDIO_ENABLED", ["", "true", "TRUE", "1"], { MCP_STDIO_ALLOWED_COMMANDS: "npx" });
each("MCP_STDIO_ALLOWED_COMMANDS", ["", " ", "npx", "npx,uvx", " npx , uvx ", ",", "a,,b", "\u00a0npx"], {
  MCP_STDIO_ENABLED: "true",
});
each("RAKAZO_ADMIN_EMAILS", [
  "", " ", "a@b.test", "A@B.TEST", "a@b.test, c@d.test", "a@b.test c@d.test", "a@b.test,\u00a0c@d.test",
  "İ@b.test", "a@b.test;c@d.test", "\u2028a@b.test",
]);
each("PHONE_CALLS_ENABLED", ["", "true", "TRUE", "1"]);
for (const lab of ["TICKET_BOARD_ENABLED", "CODE_MODE_ENABLED", "CODE_FIRST_ENABLED", "DOC_MODE_ENABLED", "DATA_MODE_ENABLED"])
  each(lab, ["", "true", "TRUE", "1"]);
each("PI_DEFAULT_PROVIDER", [
  "", " ", "openrouter", "anthropic", "deepseek", "google", "amazon-bedrock", "claude-code", "local",
  "openai", "azure", "azure-openai-responses", "x", " anthropic ", "constructor", "__proto__", "Anthropic",
]);
each("PI_DEFAULT_MODEL", ["", " ", "m", " m ", "null", "undefined", "anthropic/claude-x"]);
for (const provider of ["openrouter", "anthropic", "deepseek", "amazon-bedrock", "claude-code", "google", "local", "openai"]) {
  for (const model of [undefined, "m1"]) {
    for (const credentials of [undefined, "host", " host ", "Host"]) {
      for (const key of [undefined, "", " ", "k"]) {
        const keyEnv: Record<string, string> = {
          openrouter: "OPENROUTER_API_KEY",
          anthropic: "ANTHROPIC_API_KEY",
          deepseek: "DEEPSEEK_API_KEY",
        };
        const keyName = keyEnv[provider];
        if (key !== undefined && !keyName) continue;
        add(`model-${provider}-${model ?? "unset"}-${credentials ?? "unset"}-${key ?? "unset"}`, {
          PI_DEFAULT_PROVIDER: provider,
          PI_DEFAULT_MODEL: model,
          PI_DEFAULT_CREDENTIALS: credentials,
          ...(keyName ? { [keyName]: key } : {}),
          ...(provider === "local" ? { RAKAZO_LOCAL_MODELS: "m1" } : {}),
        });
      }
    }
  }
}
for (const models of [undefined, "", "m1", "m1,m2", "other", " m1 "])
  add(`local-models-${models ?? "unset"}`, {
    PI_DEFAULT_PROVIDER: "local",
    PI_DEFAULT_MODEL: "m1",
    PI_DEFAULT_CREDENTIALS: "host",
    RAKAZO_LOCAL_MODELS: models,
  });

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

async function derive(env: Env) {
  const source = { ...BASE, ...env };
  for (const key of Object.keys(source)) if (source[key] === undefined) delete source[key];
  let app: any;
  try {
    app = loadEnv(source as NodeJS.ProcessEnv);
  } catch (error) {
    return { boots: false, error: (error as Error).message };
  }
  let billing = false;
  let billingError: string | undefined;
  try {
    billing = Boolean(stripeBillingConfigFromEnv(app));
    if (!billing && app.billingEmulator) billing = true;
  } catch (error) {
    billingError = (error as Error).message;
  }
  let apns: "none" | "configured" | "invalid" = "none";
  try {
    apns = apnsVoipConfig(source) ? "configured" : "none";
  } catch {
    apns = "invalid";
  }
  let wallet: { id: string; name: string } | null = null;
  try {
    const provider: any = await createPaymentWalletProvider(source as NodeJS.ProcessEnv);
    wallet = provider ? { id: provider.describe().id, name: provider.displayName } : null;
  } catch (error) {
    wallet = null;
  }
  return {
    boots: true,
    billingError,
    me: {
      maxUploadSizeBytes: attachmentMaxBytes(app),
      maxFileUploadSizeBytes: fileUploadMaxBytes(app),
      maxAttachmentsPerMessage: attachmentMaxCount(app),
      navLinks: jsonSafe(app.navLinks ?? []),
      mobileApp: jsonSafe(app.mobileApp ?? {}),
      driveUrl: app.driveUrl ?? null,
      webOrigin: app.webOrigin,
      deploymentLabs: jsonSafe(app.deploymentLabs ?? []),
      computerSettingsEnabled: Boolean(app.computerSettingsEnabled),
      desktopHostChoiceEnabled: Boolean(app.desktopStackToken),
      sandboxProvider: app.sandboxProvider,
      agentRuntime: app.agentRuntime,
      mcpStdioAvailable: mcpStdioAvailable({
        stdioEnabled: app.mcpStdioEnabled,
        allowedCommands: app.mcpStdioAllowedCommands,
      }),
      adminEmails: jsonSafe(app.adminEmails ?? []),
      phoneCallsEnabled: app.phoneCallsEnabled === true,
      defaultProvider: app.defaultProvider,
      defaultModel: app.defaultModel,
      deploymentModelConfigured: Boolean(app.deploymentModelConfigured),
      deploymentModelHostCredentials: Boolean(app.deploymentModelHostCredentials),
      billingEnabled: billing,
      paymentWalletProvider: wallet,
    },
    conditions: {
      billing,
      analytics: createProductAnalytics(source as NodeJS.ProcessEnv) !== undefined,
      apns,
      wallet: wallet?.id ?? "none",
    },
  };
}

const results: unknown[] = [];
for (const entry of cases) {
  const derived = await derive(entry.env);
  results.push({ name: entry.name, env: jsonSafe(entry.env), ...derived });
}

const providerIds = [
  ...Object.keys(modelProviders),
  "openrouter",
  "anthropic",
  "deepseek",
  "google",
  "local",
  "openai",
  "azure",
  "azure-openai-responses",
  "claude-code",
  "amazon-bedrock",
  "x",
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
  "",
];
const providers = [...new Set(providerIds)].map((id) => {
  const definition = modelProviderDefinition(id);
  return {
    id,
    hostCredentialSource: hostCredentialSource(id),
    deployment: definition?.deployment ?? null,
    hostCredentials: definition?.hostCredentials ?? null,
  };
});

/** The stored address goes out through MeSchema's `z.string().email()`: which ones it refuses. */
const emailSchema = MeSchema.shape.email;
const emails = [
  "a@b.test", "A@B.TEST", "a.b@c.test", "a..b@c.test", ".a@c.test", "a.@c.test", "a@b", "a@b.t",
  "a@b.te", "a@-b.test", "a@b-.test", "a@b_c.test", "a b@c.test", "a@b c.test", "", " ", "@b.test",
  "a@", "a@@b.test", "a+tag@b.test", "a'b@c.test", "a_b@c.test", "a-b@c.test", "a%b@c.test",
  "a!b@c.test", "a#b@c.test", "a=b@c.test", "a/b@c.test", "a?b@c.test", "a{b@c.test", "ü@b.test",
  "a@ü.test", "a@b.tést", "a@b.t1", "a@b.123", "a@1.test", "a@b..test", "a@.b.test", "a@b.test.",
  "a@b.co.uk", "a@sub.b.test", "a@x.xn--p1ai", "a@b.中国", "\"a\"@b.test", "a@[1.2.3.4]", "a@1.2.3.4",
  "a@b.test\n", "\na@b.test", "a@b.test ", " a@b.test", "a\u00a0@b.test", "a@b.t\u0435st", "ａ@b.test",
  "a.b.c@d.e.f.test", "a--b@c.test", "a@b--c.test", "a@b.t-t", "a@b.tt-", "contract-admin@example.test",
  "x".repeat(300) + "@b.test", "a@" + "b".repeat(70) + ".test", "a@b." + "c".repeat(70),
].map((email) => ({ email, valid: emailSchema.safeParse(email).success }));

process.stdout.write(`${JSON.stringify({ base: BASE, providers, emails, cases: results }, null, 1)}\n`);
