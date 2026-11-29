import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  DecisionAnswer,
  DecisionImageAsset,
  DecisionProviderOptions,
  DecisionQuestion,
  DecisionRequest,
} from "@rakazo/adapter-kit";
import { DecisionProviderError } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import {
  autoReviewTimeoutMs,
  DEFAULT_JEV_MODEL,
  typesafeApiKey,
} from "../approvals/auto-review.js";
import { HttpDecisionProvider } from "../approvals/http-decisions.js";
import {
  BOT_MESSAGE_GATE_RUBRIC_VERSION,
  botMessageOwnerQuestion,
  botMessageRoleQuestion,
} from "./bot-message-gate.prompt.js";

/**
 * Relevance filter for bot-to-bot messages: a message to a teammate whose description does not
 * cover its subject is refused before delivery. It is not a security boundary, so every failure
 * delivers the message as it would have without the gate.
 */
export const BOT_MESSAGE_GATE_MIN_CONFIDENCE = 0.7;
const MAX_ROSTER = 40;
const MAX_DESCRIPTION_CHARS = 240;
const MAX_MESSAGE_CHARS = 2_000;
const MAX_TASK_CHARS = 400;
/** Images per message and bytes per image; a larger or extra image is left out and the check runs on text. */
export const BOT_MESSAGE_GATE_MAX_IMAGES = 3;
export const BOT_MESSAGE_GATE_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type BotMessageCard = { id: string; name: string; description: string };

/** The decisions provider the gate checks with; a member's saved key for it runs the check. */
export const BOT_MESSAGE_GATE_PROVIDER = "typesafe";

export type BotMessageGateInput = {
  /** The key that runs this check: the member's saved connection, else the deployment's. */
  apiKey: string;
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

/** The decision checker behind the gate; questions and rubric live in bot-message-gate.prompt.ts. */
export class DecisionBotMessageGate implements BotMessageGate {
  constructor(
    private readonly options: {
      fetch?: typeof fetch;
      timeoutMs?: number;
      minConfidence?: number;
      model?: string;
    },
  ) {}

  async check(input: BotMessageGateInput, context: AdapterContext): Promise<BotMessageGateResult> {
    const minConfidence = this.options.minConfidence ?? BOT_MESSAGE_GATE_MIN_CONFIDENCE;
    const teammates = input.roster
      .filter((bot) => bot.id !== input.sender.id && bot.id !== input.recipient.id)
      .slice(0, MAX_ROSTER)
      .map((bot, index) => ({ key: `t${index + 1}`, bot }));
    const { assets, references } = botMessageImageAssets(input.images);
    const questions: Record<string, DecisionQuestion> = { role_fit: botMessageRoleQuestion() };
    if (teammates.length > 0) {
      questions.owner = botMessageOwnerQuestion(
        Object.fromEntries(teammates.map(({ key, bot }) => [key, bot.name])),
      );
    }
    const request: DecisionRequest = {
      model: this.options.model ?? DEFAULT_JEV_MODEL,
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

    let answers: Record<string, DecisionAnswer>;
    let model: string;
    try {
      const provider = new HttpDecisionProvider(BOT_MESSAGE_GATE_PROVIDER, {
        apiKey: input.apiKey,
        fetch: this.options.fetch,
        onUsage: input.usage,
      });
      const result = await provider.decide(request, {
        ...context,
        signal: deadlineSignal(this.options.timeoutMs ?? autoReviewTimeoutMs(), context.signal),
      });
      answers = result.answers;
      model = result.model;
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

    const role = answers.role_fit;
    const owner = answers.owner;
    const roleConfidence = role?.confidence ?? 0;
    getLogger().info("bot message gate checked", {
      model,
      role: role?.choice,
      roleConfidence,
      recipientId: input.recipient.id,
      senderId: input.sender.id,
      rubric: BOT_MESSAGE_GATE_RUBRIC_VERSION,
    });
    if (role?.choice === "on_role")
      return { refused: false, gate: { verdict: "on_role", confidence: roleConfidence } };
    if (role?.choice !== "off_role" || roleConfidence < minConfidence)
      // An unsure checker delivers: a refusal needs a confident off-role answer.
      return { refused: false, gate: { verdict: "unsure", confidence: roleConfidence } };

    const pick =
      owner && (owner.confidence ?? 0) >= minConfidence && owner.choice !== "none"
        ? teammates.find(({ key }) => key === owner.choice)?.bot.name
        : undefined;
    getLogger().info("bot message gate refused", {
      recipientId: input.recipient.id,
      senderId: input.sender.id,
      confidence: roleConfidence,
      teammateFound: pick !== undefined,
      rubric: BOT_MESSAGE_GATE_RUBRIC_VERSION,
    });
    return { refused: true, confidence: roleConfidence, teammate: pick };
  }
}

/**
 * The key a check runs with: the member's saved connection first, then the deployment's
 * TYPESAFE_API_KEY. Undefined means there is no checker, and the message is not checked.
 */
export function botMessageGateKey(
  savedKey: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return savedKey?.trim() || typesafeApiKey(env);
}

/**
 * The gate for this deployment. It runs only when a key is available for a check (see
 * botMessageGateKey); `RAKAZO_BOT_MESSAGE_GATE=off` turns it off altogether.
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
