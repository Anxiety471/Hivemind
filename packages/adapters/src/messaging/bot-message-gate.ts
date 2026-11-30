import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  DecisionImageAsset,
  DecisionProviderOptions,
  DecisionQuestion,
  DecisionRequest,
  DecisionResult,
} from "@rakazo/adapter-kit";
import { choiceAnswer, DecisionProviderError, noulAnswer } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import {
  autoReviewTimeoutMs,
  DEFAULT_JEV_MODEL,
  typesafeApiKey,
} from "../approvals/auto-review.js";
import { savedDecisionApiKey } from "../approvals/decision-key.js";
import type { DecisionTransport } from "../decisions/decision-models.js";
import { decisionModel } from "../decisions/decision-models.js";
import { HttpDecisionProvider } from "../decisions/http-decision-provider.js";
import { effectiveModelRole } from "../models/model-roles.js";
import {
  BOT_MESSAGE_GATE_RUBRIC_VERSION,
  botMessageOwnerExistsQuestion,
  botMessageOwnerQuestion,
  botMessageRoleQuestion,
} from "./bot-message-gate.prompt.js";

/** A message is refused only when the checker puts no more than this on the recipient's role covering it. */
export const BOT_MESSAGE_GATE_MAX_ON_ROLE = 0.15;
/**
 * A refusal names a teammate only when the checker puts at least this both on some teammate
 * covering the subject and on its pick.
 */
export const BOT_MESSAGE_GATE_MIN_OWNER_PROBABILITY = 0.7;
const MAX_ROSTER = 40;
const MAX_DESCRIPTION_CHARS = 240;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_TASK_CHARS = 400;
/** Images per message and bytes per image; a larger or extra image is left out and the check runs on text. */
export const BOT_MESSAGE_GATE_MAX_IMAGES = 3;
export const BOT_MESSAGE_GATE_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type BotMessageCard = { id: string; name: string; description: string };

/** The deployment's decisions provider when the member has not picked a decision model. */
const DEFAULT_GATE_PROVIDER: DecisionTransport = "typesafe";

/** The decision model and key a check runs with. */
export type BotMessageGateChecker = {
  provider: DecisionTransport;
  model: string;
  apiKey: string;
};

export type BotMessageGateInput = {
  checker: BotMessageGateChecker;
  sender: BotMessageCard;
  recipient: BotMessageCard;
  /** Every active bot in the Space, the sender and recipient included. */
  roster: readonly BotMessageCard[];
  message: string;
  /** The sender's current task prompt, when it has one. */
  senderTask?: string;
  /** Attached files; only PNG and JPEG content is sent, the rest is ignored. */
  images: readonly Uint8Array[];
  usage?: DecisionProviderOptions["onUsage"];
};

/** What the gate said about a delivered message, stored on its sent block. */
export type BotMessageGateRecord = {
  verdict: "on_role" | "unsure" | "unchecked";
  confidence?: number;
};

export type BotMessageGateResult =
  | { refused: false; gate: BotMessageGateRecord }
  | { refused: true; confidence: number; teammate?: string };

export interface BotMessageGate {
  check(input: BotMessageGateInput, context: AdapterContext): Promise<BotMessageGateResult>;
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function card(bot: BotMessageCard) {
  return { name: bot.name, description: truncate(bot.description, MAX_DESCRIPTION_CHARS) };
}

/** PNG or JPEG by its leading bytes, never by the file name. */
export function botMessageImageFormat(bytes: Uint8Array): "png" | "jpg" | undefined {
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return undefined;
}

/** Assets keyed by a fresh reference per request, plus the references to write into state. */
export function botMessageImageAssets(images: readonly Uint8Array[]): {
  assets: Record<string, DecisionImageAsset>;
  references: string[];
} {
  const assets: Record<string, DecisionImageAsset> = {};
  for (const bytes of images) {
    if (Object.keys(assets).length >= BOT_MESSAGE_GATE_MAX_IMAGES) break;
    if (bytes.byteLength === 0 || bytes.byteLength > BOT_MESSAGE_GATE_MAX_IMAGE_BYTES) continue;
    const format = botMessageImageFormat(bytes);
    if (!format) continue;
    assets[randomUUID()] = {
      type: "image",
      format,
      data_base64: Buffer.from(bytes).toString("base64"),
    };
  }
  return { assets, references: Object.keys(assets) };
}

/**
 * Relevance filter for bot-to-bot messages: a message to a teammate whose description does not
 * cover its subject is refused before delivery. It is not a security boundary, so every failure
 * delivers the message as it would have without the gate. Questions and rubric live in
 * bot-message-gate.prompt.ts.
 */
export class DecisionBotMessageGate implements BotMessageGate {
  constructor(private readonly options: { fetch?: typeof fetch; timeoutMs?: number }) {}

  async check(input: BotMessageGateInput, context: AdapterContext): Promise<BotMessageGateResult> {
    const teammates = input.roster
      .filter((bot) => bot.id !== input.sender.id && bot.id !== input.recipient.id)
      .slice(0, MAX_ROSTER)
      .map((bot, index) => ({ key: `t${index + 1}`, bot }));
    const { assets, references } = botMessageImageAssets(input.images);
    const questions: Record<string, DecisionQuestion> = { role_fit: botMessageRoleQuestion() };
    if (teammates.length > 0) {
      questions.owner_exists = botMessageOwnerExistsQuestion();
      questions.owner = botMessageOwnerQuestion(
        Object.fromEntries(teammates.map(({ key, bot }) => [key, bot.name])),
      );
    }
    const request: DecisionRequest = {
      model: input.checker.model,
      state: {
        rubricVersion: BOT_MESSAGE_GATE_RUBRIC_VERSION,
        sender: card(input.sender),
        recipient: card(input.recipient),
        teammates: teammates.map(({ key, bot }) => ({ id: key, ...card(bot) })),
        message: {
          text: truncate(input.message, MAX_MESSAGE_CHARS),
          ...(references.length > 0 ? { images: references } : {}),
        },
        ...(input.senderTask?.trim()
          ? { sender_task: truncate(input.senderTask, MAX_TASK_CHARS) }
          : {}),
      },
      questions,
      ...(references.length > 0 ? { assets } : {}),
    };

    let result: DecisionResult;
    try {
      const provider = new HttpDecisionProvider(input.checker.provider, {
        apiKey: input.checker.apiKey,
        fetch: this.options.fetch,
        onUsage: input.usage,
      });
      result = await provider.decide(request, {
        ...context,
        signal: deadlineSignal(this.options.timeoutMs ?? autoReviewTimeoutMs(), context.signal),
      });
    } catch (error) {
      // Fail open: the message goes through as it would without the gate. Only the kind is logged.
      const kind = error instanceof DecisionProviderError ? error.kind : "unknown";
      getLogger().warn("bot message gate unchecked", {
        kind,
        recipientId: input.recipient.id,
        rubric: BOT_MESSAGE_GATE_RUBRIC_VERSION,
      });
      return { refused: false, gate: { verdict: "unchecked" } };
    }

    const onRole = noulAnswer(result, "role_fit");
    const ownerExists = noulAnswer(result, "owner_exists");
    const owner = choiceAnswer(result, "owner");
    const ownerProbability = owner?.probabilities?.[owner.choice];
    getLogger().info("bot message gate checked", {
      model: result.model,
      onRole,
      ownerExists,
      ownerProbability,
      recipientId: input.recipient.id,
      senderId: input.sender.id,
      rubric: BOT_MESSAGE_GATE_RUBRIC_VERSION,
    });
    if (onRole === undefined) return { refused: false, gate: { verdict: "unsure" } };
    if (onRole >= 0.5) return { refused: false, gate: { verdict: "on_role", confidence: onRole } };
    // An unsure checker delivers: a refusal needs a likely off-role answer.
    if (onRole > BOT_MESSAGE_GATE_MAX_ON_ROLE)
      return { refused: false, gate: { verdict: "unsure", confidence: onRole } };

    const pick =
      owner &&
      (ownerExists ?? 0) >= BOT_MESSAGE_GATE_MIN_OWNER_PROBABILITY &&
      (ownerProbability ?? 0) >= BOT_MESSAGE_GATE_MIN_OWNER_PROBABILITY
        ? teammates.find(({ key }) => key === owner.choice)?.bot.name
        : undefined;
    getLogger().info("bot message gate refused", {
      recipientId: input.recipient.id,
      senderId: input.sender.id,
      onRole,
      teammateFound: pick !== undefined,
      rubric: BOT_MESSAGE_GATE_RUBRIC_VERSION,
    });
    return { refused: true, confidence: 1 - onRole, teammate: pick };
  }
}

/**
 * The decision model and key a check runs with: the member's approval decision model when its
 * provider has a saved key, else Jev with the member's saved TypeSafe key or the deployment's
 * TYPESAFE_API_KEY. Undefined means there is no checker, and the message is not checked.
 */
export async function botMessageGateChecker(
  deps: Parameters<typeof savedDecisionApiKey>[0],
  scope: { userId: string; spaceId: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<BotMessageGateChecker | undefined> {
  const approval = (await effectiveModelRole(deps.prisma, scope, "approval", {})).primary;
  const chosen = approval ? decisionModel(approval.provider, approval.modelId) : undefined;
  if (chosen) {
    const apiKey = await savedDecisionApiKey(deps, scope, chosen.provider);
    if (apiKey) return { provider: chosen.provider, model: chosen.id, apiKey };
  }
  const apiKey =
    (await savedDecisionApiKey(deps, scope, DEFAULT_GATE_PROVIDER)) ?? typesafeApiKey(env);
  return apiKey ? { provider: DEFAULT_GATE_PROVIDER, model: DEFAULT_JEV_MODEL, apiKey } : undefined;
}

/**
 * The gate for this deployment. It runs only when a checker is available (see
 * botMessageGateChecker); `RAKAZO_BOT_MESSAGE_GATE=off` turns it off altogether.
 */
export function createBotMessageGate(
  env: NodeJS.ProcessEnv = process.env,
  options: { fetch?: typeof fetch } = {},
): BotMessageGate | undefined {
  if (env.RAKAZO_BOT_MESSAGE_GATE?.trim().toLowerCase() === "off") return undefined;
  return new DecisionBotMessageGate({
    fetch: options.fetch,
    timeoutMs: autoReviewTimeoutMs(env),
  });
}
