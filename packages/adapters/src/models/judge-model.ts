import type { AgentRunModel, AgentRunRequest, SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { appliedModelRole, findModelCredential } from "@rakazo/db";
import { hostedModelCreditObserver } from "./credits/model-credit-observer.js";
import {
  persistRefreshedModelCredential,
  refreshStoredModelCredential,
  resolveStoredModelAuth,
  retireToReconnectMarker,
} from "./model-credential-refresh.js";
import { deploymentModelRole, resolveMemberMainModel } from "./model-roles.js";
import type { ModelCredential } from "./model-selection.js";
import { findConnectedModelCredential, hasHostedModelCredits } from "./model-selection.js";
import { connectionModelSettings } from "./model-settings.js";

/** The deployment's default model and key, plus an optional judge override. */
export interface JudgeModelDeps {
  prisma: PrismaClient;
  secrets: SecretStore;
  deploymentProvider: string;
  deploymentModel: string;
  deploymentModelKey?: string;
  providerOverride?: string;
  modelOverride?: string;
  /** The instance flag (`MCP_ALLOW_PRIVATE_ENDPOINT`). */
  allowPrivateEndpoint?: boolean;
}

export interface JudgeModelBot {
  userId: string;
  spaceId: string;
  modelProvider: string | null;
  modelId: string | null;
}

/** The member's main-role backups, tried in order when the judge's model cannot answer. */
export type JudgeModelBackups = Required<
  Pick<AgentRunRequest, "fallbackModels" | "resolveFallbackModel">
>;

/**
 * The model a small judge call runs on: the override when one is set and connected, else the
 * member's main model, else the deployment default. Null when none can run. On the member's main
 * model, its role backups come along so a failing account does not end the judgment.
 */
export async function resolveJudgeModel(
  deps: JudgeModelDeps,
  bot: JudgeModelBot,
): Promise<{ model: AgentRunModel; backups?: JudgeModelBackups } | null> {
  const settings = await deps.prisma.deploymentSettings.findUnique({
    where: { id: "default" },
  });
  const scope = { userId: bot.userId, spaceId: bot.spaceId };
  const member = await resolveMemberMainModel(
    { prisma: deps.prisma, secretStore: deps.secrets },
    scope,
  );
  const requestedProvider = deps.providerOverride ?? bot.modelProvider;
  const requestedModel = deps.modelOverride ?? bot.modelId;
  const overrideCredential = requestedProvider
    ? await findModelCredential(deps.prisma, scope, requestedProvider)
    : null;
  const explicitJudgeOverride = Boolean(deps.providerOverride && deps.modelOverride);
  const useOverride = Boolean(
    requestedProvider && requestedModel && (explicitJudgeOverride || overrideCredential),
  );
  // The member's main model runs on its connection, or on funded deployment credits.
  const main =
    member &&
    (member.credential ||
      (settings?.modelCreditsEnabled &&
        (await hasHostedModelCredits(deps.prisma, scope, member.provider))))
      ? member
      : null;
  const fallback = deploymentModelRole("main", {
    settings,
    deployment: { provider: deps.deploymentProvider, model: deps.deploymentModel },
  }).primary;
  const credential = useOverride ? overrideCredential : (main?.credential ?? null);
  const provider = useOverride ? requestedProvider : (main ?? fallback)?.provider;
  const modelId = useOverride ? requestedModel : (main ?? fallback)?.modelId;
  if (!provider || !modelId) return null;
  const creditsEnabled = settings?.modelCreditsEnabled === true;
  const model = await judgeModelOn(deps, bot, creditsEnabled, provider, modelId, credential);
  if (!model) return null;
  if (useOverride || !main) return { model };
  const backups = await mainRoleBackups(deps, bot, creditsEnabled, main);
  return backups ? { model, backups } : { model };
}

/** The main role's backups other than the primary's own connection, resolved only when tried. */
async function mainRoleBackups(
  deps: JudgeModelDeps,
  bot: JudgeModelBot,
  creditsEnabled: boolean,
  primary: { provider: string; modelId: string; credential: ModelCredential },
): Promise<JudgeModelBackups | undefined> {
  const scope = { userId: bot.userId, spaceId: bot.spaceId };
  const { backups } = await appliedModelRole(deps.prisma, scope, "main");
  const fallbackModels = backups
    .filter(
      (backup) =>
        backup.provider !== primary.provider ||
        backup.modelId !== primary.modelId ||
        (backup.credentialId !== undefined && backup.credentialId !== primary.credential?.id),
    )
    .map(({ provider, modelId, credentialId }) => ({
      provider,
      id: modelId,
      ...(credentialId ? { connectionId: credentialId } : {}),
    }));
  if (!fallbackModels.length) return undefined;
  return {
    fallbackModels,
    resolveFallbackModel: async (provider, modelId, connectionId) => {
      if (
        !fallbackModels.some(
          (choice) =>
            choice.provider === provider &&
            choice.id === modelId &&
            choice.connectionId === connectionId,
        )
      ) {
        throw new Error("Backup model is not selected");
      }
      const credential = await findConnectedModelCredential(
        deps.prisma,
        deps.secrets,
        scope,
        provider,
        modelId,
        { credentialId: connectionId },
      );
      const model = await judgeModelOn(deps, bot, creditsEnabled, provider, modelId, credential);
      if (!model) throw new Error("The backup model's connection is gone");
      return model;
    },
  };
}

/** One model on its connection, or on the deployment's key or credits when it has none. */
async function judgeModelOn(
  deps: JudgeModelDeps,
  bot: JudgeModelBot,
  creditsEnabled: boolean,
  provider: string,
  modelId: string,
  credential: ModelCredential,
): Promise<AgentRunModel | null> {
  const scope = { userId: bot.userId, spaceId: bot.spaceId };
  const hosted = creditsEnabled && (await hasHostedModelCredits(deps.prisma, scope, provider));
  if (!credential || hosted) {
    const apiKey = provider === deps.deploymentProvider ? deps.deploymentModelKey : undefined;
    const callObserver = creditsEnabled
      ? await hostedModelCreditObserver(deps.prisma, scope)
      : undefined;
    return { provider, id: modelId, ...(apiKey ? { apiKey } : {}), callObserver };
  }

  const secret = await deps.prisma.secret.findFirst({
    where: { id: credential.secretId, userId: bot.userId, spaceId: null },
  });
  if (!secret) return null;
  const plaintext = await deps.secrets.load(secret.ciphertext, secret.id);
  const retire = retireToReconnectMarker(
    deps.prisma,
    deps.secrets,
    { userId: bot.userId, spaceId: bot.spaceId },
    credential,
  );
  const auth = await resolveStoredModelAuth(
    deps.prisma,
    deps.secrets,
    scope,
    credential,
    plaintext,
    provider,
  );
  const parsed = auth.secret;
  const modelSettings = connectionModelSettings(parsed, provider, modelId, credential);
  const limit = {
    ...(modelSettings.maxTokens !== undefined ? { maxTokens: modelSettings.maxTokens } : {}),
    ...(modelSettings.contextWindow !== undefined
      ? { contextWindow: modelSettings.contextWindow }
      : {}),
    ...(modelSettings.reasoning !== undefined ? { reasoning: modelSettings.reasoning } : {}),
  };
  const context = parsed.kind === "oauth" ? {} : { cacheCapabilities: parsed.cacheCapabilities };
  if (parsed.kind === "oauth") {
    return {
      model: {
        provider,
        id: modelId,
        ...limit,
        oauth: {
          credential: { ...parsed.credential },
          persist: persistRefreshedModelCredential(deps.prisma, deps.secrets, scope, secret.id),
          refresh: refreshStoredModelCredential(
            deps.prisma,
            deps.secrets,
            scope,
            credential,
            provider,
          ),
          retire,
        },
      },
    };
  }
  if (parsed.kind === "openai_compatible") {
    return {
      provider,
      id: modelId,
      apiKey: parsed.apiKey,
      baseUrl: parsed.baseUrl,
      headers: parsed.headers,
      allowPrivateEndpoint: deps.allowPrivateEndpoint === true,

      ...limit,
      ...context,
    };
  }
  return {
    provider,
    id: modelId,
    apiKey: auth.apiKey,
    projectId: parsed.projectId,
    region: parsed.region,
    ...limit,
    ...context,
  };
}
