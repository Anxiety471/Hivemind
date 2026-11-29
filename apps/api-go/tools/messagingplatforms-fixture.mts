/**
 * Emits the deployment-environment fixture the Go config guard
 * (`internal/config/messaging_fixture_test.go`) compares against: what `messaging.status`
 * reports for a given environment.
 *
 * TypeScript is the oracle, not a re-derivation: each case's answer comes from the shipped
 * composition path itself — `messagingEnvFromProcess` → `messagingPlatformsFromEnv` → the same
 * slack filter, `isMessagingSurfaceEnabled`, `ChatSdkMessagingSurface` and
 * `InstalledMessagingSurface` that apps/api/src/app.ts:417-432 builds — then read exactly as
 * `deps.messaging` is read in apps/api/src/routes/messaging.ts:50-72. A platform added to the
 * table, a required credential renamed, or a surface rule changed in TypeScript changes this
 * fixture, and the Go test fails until the Go side follows.
 *
 * `isMessagingEnabled` also refuses under vitest, which the gateway is never; VITEST is cleared
 * while each case is answered so the oracle is the production composition.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/messagingplatforms-fixture.mts \
 *     > apps/api-go/internal/config/testdata/messaging-platforms.json
 */
import { isMessagingSurfaceEnabled, messagingEnvFromProcess, messagingPlatformsFromEnv } from "../../../packages/adapters/src/messaging/messaging-platforms.ts";
import { ChatSdkMessagingSurface } from "../../../packages/adapters/src/messaging/chat-sdk-surface.ts";
import { InstalledMessagingSurface } from "../../../packages/adapters/src/messaging/installed-messaging-surface.ts";
import { SlackInstallProvider } from "../../../packages/adapters/src/providers/messaging/slack/slack-install-provider.ts";

type Env = Record<string, string | undefined>;

const DEFAULT_API_URL = "http://127.0.0.1:3100";

/** The trim app.ts's `optional()` and messagingEnvFromProcess's `clean()` apply to a value. */
function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

/** apps/api/src/app.ts:417-432 and deps.messaging (app.ts:825-834), read as messaging.status does. */
function reported(env: Env, deploymentModelConfigured: boolean) {
  const values = messagingEnvFromProcess(env);
  const slackClientId = clean(env.SLACK_CLIENT_ID);
  const slackClientSecret = clean(env.SLACK_CLIENT_SECRET);
  const slackSigningSecret = clean(env.SLACK_SIGNING_SECRET);
  const apiUrl = env.API_URL ?? DEFAULT_API_URL;
  if (
    (slackClientId || slackClientSecret) &&
    (!slackClientId || !slackClientSecret || !slackSigningSecret || !apiUrl)
  )
    throw new Error(
      "Slack workspace installs require client ID, client secret, signing secret and API_URL",
    );

  const platforms = messagingPlatformsFromEnv(values, { pollInboundMessages: true }).filter(
    (platform) => platform.provider !== "slack" || !slackClientId,
  );
  const openSignup = env.MESSAGING_OPEN_SIGNUP === "true";
  const legacy = isMessagingSurfaceEnabled(platforms, {
    deploymentModelConfigured,
    openSignup,
  })
    ? new ChatSdkMessagingSurface(platforms)
    : undefined;
  const messaging =
    slackClientId && slackClientSecret && slackSigningSecret && apiUrl
      ? new InstalledMessagingSurface(
          {} as never,
          new SlackInstallProvider({
            clientId: slackClientId,
            clientSecret: slackClientSecret,
            signingSecret: slackSigningSecret,
            redirectUri: new URL("/api/v1/messaging/install/slack/callback", apiUrl).toString(),
          }),
          legacy,
        )
      : legacy;
  const mounted = messaging?.platforms() ?? [];
  return {
    enabled: Boolean(messaging),
    providers: mounted.map((platform) => platform.provider),
    addresses: Object.fromEntries(
      mounted.flatMap((platform) => (platform.address ? [[platform.provider, platform.address]] : [])),
    ),
    openSignup,
  };
}

type FixtureCase = {
  name: string;
  /** The deployment variables this case sets; absent names are unset. */
  env: Env;
  deploymentModelConfigured: boolean;
  /** The TypeScript API refuses to compose with this environment. */
  error?: string;
  expected?: ReturnType<typeof reported>;
};

const SENDBLUE = {
  SENDBLUE_API_KEY_ID: "key-id",
  SENDBLUE_API_SECRET: "api-secret",
  SENDBLUE_SIGNING_SECRET: "signing-secret",
  SENDBLUE_PHONE_NUMBER: "+15550001111",
};
const SLACK_ENV = { SLACK_BOT_TOKEN: "xoxb-token", SLACK_SIGNING_SECRET: "slack-signing" };
const SLACK_INSTALL = {
  SLACK_CLIENT_ID: "client-id",
  SLACK_CLIENT_SECRET: "client-secret",
  SLACK_SIGNING_SECRET: "slack-signing",
  API_URL: "https://api.contract.test",
};
const TEAMS = {
  TEAMS_APP_ID: "app-id",
  TEAMS_APP_PASSWORD: "password",
  TEAMS_APP_TENANT_ID: "tenant",
};
const WHATSAPP = {
  WHATSAPP_ACCESS_TOKEN: "access-token",
  WHATSAPP_PHONE_NUMBER_ID: "phone-id",
  WHATSAPP_APP_SECRET: "app-secret",
  WHATSAPP_VERIFY_TOKEN: "verify-token",
};
const TELEGRAM = {
  TELEGRAM_BOT_TOKEN: "123:bot-token",
  TELEGRAM_WEBHOOK_SECRET_TOKEN: "webhook-secret",
};
const LARK = {
  LARK_APP_ID: "lark-app",
  LARK_APP_SECRET: "lark-secret",
  LARK_VERIFICATION_TOKEN: "lark-token",
};
const PHOTON = { PHOTON_PROJECT_ID: "project", PHOTON_PROJECT_SECRET: "project-secret" };

const cases: FixtureCase[] = [
  { name: "nothing-configured", env: {}, deploymentModelConfigured: false },
  { name: "nothing-configured-with-model", env: {}, deploymentModelConfigured: true },
  {
    name: "sendblue",
    env: { ...SENDBLUE },
    deploymentModelConfigured: false,
  },
  {
    name: "sendblue-trimmed",
    env: {
      SENDBLUE_API_KEY_ID: "  key-id  ",
      SENDBLUE_API_SECRET: "\tapi-secret\n",
      SENDBLUE_SIGNING_SECRET: " signing-secret ",
      SENDBLUE_PHONE_NUMBER: " +15550001111 ",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "sendblue-missing-signing-secret",
    env: {
      SENDBLUE_API_KEY_ID: "key-id",
      SENDBLUE_API_SECRET: "api-secret",
      SENDBLUE_PHONE_NUMBER: "+15550001111",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "sendblue-blank-phone-number",
    env: { ...SENDBLUE, SENDBLUE_PHONE_NUMBER: "   " },
    deploymentModelConfigured: false,
  },
  { name: "slack-env", env: { ...SLACK_ENV }, deploymentModelConfigured: false },
  {
    name: "slack-install",
    env: { ...SLACK_INSTALL },
    deploymentModelConfigured: false,
  },
  {
    name: "slack-install-supersedes-env-slack",
    env: { ...SLACK_INSTALL, ...SLACK_ENV, SENDBLUE_PHONE_NUMBER: "not-mounted" },
    deploymentModelConfigured: false,
  },
  {
    name: "slack-install-with-sendblue",
    env: { ...SLACK_INSTALL, ...SENDBLUE },
    deploymentModelConfigured: false,
  },
  {
    name: "slack-install-open-signup-without-model",
    env: { ...SLACK_INSTALL, ...SENDBLUE, MESSAGING_OPEN_SIGNUP: "true" },
    deploymentModelConfigured: false,
  },
  {
    name: "slack-install-partial",
    env: { SLACK_CLIENT_ID: "client-id", API_URL: "https://api.contract.test" },
    deploymentModelConfigured: false,
    error: "Slack workspace installs require client ID, client secret, signing secret and API_URL",
  },
  {
    name: "slack-install-empty-api-url",
    env: { ...SLACK_INSTALL, API_URL: "" },
    deploymentModelConfigured: false,
    error: "Slack workspace installs require client ID, client secret, signing secret and API_URL",
  },
  { name: "teams", env: { ...TEAMS }, deploymentModelConfigured: false },
  { name: "whatsapp", env: { ...WHATSAPP }, deploymentModelConfigured: false },
  { name: "telegram", env: { ...TELEGRAM }, deploymentModelConfigured: false },
  { name: "lark", env: { ...LARK }, deploymentModelConfigured: false },
  { name: "photon", env: { ...PHOTON }, deploymentModelConfigured: false },
  {
    name: "every-platform",
    env: { ...SENDBLUE, ...SLACK_ENV, ...TEAMS, ...WHATSAPP, ...TELEGRAM, ...LARK, ...PHOTON },
    deploymentModelConfigured: false,
  },
  {
    name: "named-telegram-bots",
    env: {
      ...TELEGRAM,
      TELEGRAM_BOT_TOKEN_A: "111:a-token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_A: "a-secret",
      TELEGRAM_BOT_TOKEN_B: "222:b-token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_B: "b-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-telegram-skips-the-default-token",
    env: {
      ...TELEGRAM,
      TELEGRAM_BOT_TOKEN_A: "123:bot-token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_A: "a-secret",
      TELEGRAM_BOT_TOKEN_B: "222:b-token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_B: "b-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-telegram-keeps-the-first-sorted-name",
    env: {
      TELEGRAM_BOT_TOKEN_Z: "same:token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_Z: "z-secret",
      TELEGRAM_BOT_TOKEN_A: "same:token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_A: "a-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-telegram-needs-its-secret",
    env: {
      ...TELEGRAM,
      TELEGRAM_BOT_TOKEN_A: "111:a-token",
      TELEGRAM_BOT_TOKEN_B: "222:b-token",
      TELEGRAM_WEBHOOK_SECRET_TOKEN_B: "b-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-telegram-lowercase-suffix-is-not-a-name",
    env: { ...TELEGRAM, "TELEGRAM_BOT_TOKEN_a": "111:a-token", "TELEGRAM_WEBHOOK_SECRET_TOKEN_a": "a-secret" },
    deploymentModelConfigured: false,
  },
  {
    name: "named-photon-projects",
    env: {
      ...PHOTON,
      PHOTON_PROJECT_ID_A: "a-project",
      PHOTON_PROJECT_SECRET_A: "a-secret",
      PHOTON_PROJECT_ID_B: "b-project",
      PHOTON_PROJECT_SECRET_B: "b-secret",
      PHOTON_WEBHOOK_SECRET_B: "b-webhook",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-photon-skips-the-default-project",
    env: {
      ...PHOTON,
      PHOTON_PROJECT_ID_A: "project",
      PHOTON_PROJECT_SECRET_A: "a-secret",
      PHOTON_PROJECT_ID_B: "b-project",
      PHOTON_PROJECT_SECRET_B: "b-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "named-photon-keeps-the-first-sorted-name",
    env: {
      PHOTON_PROJECT_ID_Z: "same-project",
      PHOTON_PROJECT_SECRET_Z: "z-secret",
      PHOTON_PROJECT_ID_A: "same-project",
      PHOTON_PROJECT_SECRET_A: "a-secret",
    },
    deploymentModelConfigured: false,
  },
  {
    name: "open-signup-with-a-model",
    env: { ...SENDBLUE, MESSAGING_OPEN_SIGNUP: "true" },
    deploymentModelConfigured: true,
  },
  {
    name: "open-signup-without-a-model-hides-the-platforms",
    env: { ...SENDBLUE, MESSAGING_OPEN_SIGNUP: "true" },
    deploymentModelConfigured: false,
  },
  {
    name: "open-signup-is-an-exact-string",
    env: { ...SENDBLUE, MESSAGING_OPEN_SIGNUP: "TRUE" },
    deploymentModelConfigured: false,
  },
  {
    name: "open-signup-is-not-trimmed",
    env: { ...SENDBLUE, MESSAGING_OPEN_SIGNUP: " true " },
    deploymentModelConfigured: false,
  },
  {
    name: "slack-signing-secret-alone-is-tolerated",
    env: { SLACK_SIGNING_SECRET: "slack-signing" },
    deploymentModelConfigured: false,
  },
];

const VITEST = process.env.VITEST;
delete process.env.VITEST;
const answered = cases.map((entry) => {
  try {
    return { ...entry, expected: reported(entry.env, entry.deploymentModelConfigured) };
  } catch (error) {
    return { ...entry, error: (error as Error).message };
  }
});
if (VITEST !== undefined) process.env.VITEST = VITEST;

for (const entry of answered) {
  const declared = cases.find((candidate) => candidate.name === entry.name)!;
  if (Boolean(declared.error) !== Boolean(entry.error))
    throw new Error(`${entry.name}: the generator's expectation and the oracle disagree`);
}

process.stdout.write(
  `${JSON.stringify({ source: "apps/api-go/tools/messagingplatforms-fixture.mts", cases: answered }, null, 1)}\n`,
);
