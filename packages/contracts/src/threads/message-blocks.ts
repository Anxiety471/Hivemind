import * as z from "zod";
import { PAGE_TITLE_MAX_LENGTH } from "../artifacts/pages.js";
import {
  botSecretDestinationSchema,
  LoginFieldLabels,
  OneTimeCodeTarget,
} from "../bots/bot-secrets.js";
import { Id, ThinkingLevelSchema } from "../ids.js";
import { AgentImportSetupItemSchema } from "../integrations/agent-import-setup.js";
import { McpTransportSchema } from "../integrations/mcp.js";
import { McpAppCspSchema } from "../integrations/mcp-app.js";
import { ToolCardSchema } from "../integrations/tool-card.js";

export const MessageRole = z.enum(["user", "bot", "system"]);
export const BotMessageIntent = z.enum(["request", "result", "question", "status", "fyi"]);
export type BotMessageIntent = z.infer<typeof BotMessageIntent>;

export const MAX_CHART_DATA_ROWS = 5_000;

const ChartSpec = z.record(z.string(), z.any());

function embeddedChartRowCount(spec: Record<string, unknown>): number {
  const specData = Array.isArray(spec.data) ? spec.data.length : 0;
  const markData = Array.isArray(spec.marks)
    ? spec.marks.reduce((total, mark) => {
        if (!mark || typeof mark !== "object" || !Array.isArray(mark.data)) return total;
        return total + mark.data.length;
      }, 0)
    : 0;
  return specData + markData;
}

const ChartBlock = z
  .object({
    kind: z.literal("chart"),
    name: z.string(),
    /** Declarative Observable Plot spec, validated by render_plot before publish.
        z.any keeps the inferred type JSON-assignable for persistence. */
    spec: ChartSpec,
    data: z.array(z.any()).max(MAX_CHART_DATA_ROWS),
  })
  .superRefine((block, ctx) => {
    if (block.data.length + embeddedChartRowCount(block.spec) <= MAX_CHART_DATA_ROWS) return;
    ctx.addIssue({
      code: "custom",
      message: `Chart data exceeds the ${MAX_CHART_DATA_ROWS.toLocaleString("en-US")}-row limit`,
    });
  });

/** What a routine row in the chat says happened. */
export const RoutineEventChange = z.enum(["created", "updated", "enabled", "disabled", "deleted"]);
export type RoutineEventChange = z.infer<typeof RoutineEventChange>;

export const SecretAskPurpose = z.enum(["otp", "password", "api_key"]);
export type SecretAskPurpose = z.infer<typeof SecretAskPurpose>;

/** The settings a bot can change on itself from chat. */
export const BotSettingsValuesSchema = z.object({
  modelProvider: z.string().trim().min(1).max(80).nullable().optional(),
  modelId: z.string().trim().min(1).max(200).nullable().optional(),
  thinkingLevel: ThinkingLevelSchema.nullable().optional(),
  autoSpeak: z.boolean().optional(),
  voiceId: z.string().max(120).nullable().optional(),
});
export type BotSettingsValues = z.infer<typeof BotSettingsValuesSchema>;

/** A payment's order as read from the page: every value is page text, none of it checked. */
export const AskReceipt = z.object({
  /** The pay button's label. */
  button: z.string().max(200).optional(),
  items: z.array(z.object({ name: z.string().max(200), amount: z.string().max(100) })).max(30),
  /** Order lines the card leaves out; `atLeast` when the page may list even more. */
  more: z.object({ count: z.number().int().positive(), atLeast: z.boolean() }).optional(),
  /** What is paid: the amount the button names, or else the page's total. */
  amount: z.string().max(100).optional(),
  amountSource: z.enum(["button", "page"]),
  /** The page's total beside a button that names its own amount. */
  total: z.string().max(100).optional(),
});
export type AskReceipt = z.infer<typeof AskReceipt>;

/** One choice on an ask; a short line under the label explains what choosing it means. */
export const AskActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** A short line under the label, such as what choosing this option means. */
  description: z.string().optional(),
  outcome: z.enum(["created", "cancelled"]).optional(),
  recommended: z.boolean().optional(),
});
export type AskAction = z.infer<typeof AskActionSchema>;

/** One independent item of a batch ask. Actionable items carry `actions`; FYI rows omit them. */
export const AskItemSchema = z.object({
  id: z.string(),
  question: z.string(),
  detail: z.string().optional(),
  ticketRef: z.string().optional(),
  /** Present on actionable items; omitted on read-only FYI rows. */
  actions: z.array(AskActionSchema).optional(),
  /** Selected choice id or custom Other text once answered. */
  answer: z.string().optional(),
});
export type AskItem = z.infer<typeof AskItemSchema>;

/** Rows a data-mode result keeps as its preview; `totalRows` still counts the whole table. */
export const MODE_RESULT_PREVIEW_ROWS = 50;
/** Tools a code-mode result names; the rest stay counted by `callsCount`. */
export const MODE_RESULT_MAX_TOOLS = 32;
/** Names a result lists beside its rows, such as a saved command or an error. */
const MODE_RESULT_LIST_MAX = 20;

export const ModeResultMode = z.enum(["code", "doc", "data"]);
export type ModeResultMode = z.infer<typeof ModeResultMode>;

/** How a mode's turn ended: done, done with something to look at, failed, paused for input, or cut short. */
const ModeResultStatus = z.enum(["ok", "warning", "error", "paused", "truncated"]);
export type ModeResultStatus = z.infer<typeof ModeResultStatus>;

type ModeResultRequiredField =
  | "callsCount"
  | "writesCount"
  | "tools"
  | "documents"
  | "columns"
  | "rows"
  | "totalRows";

/** The statuses a mode can end in, and what its card says beyond the shared fields. */
const MODE_RESULT_RULES: Record<
  ModeResultMode,
  { statuses: readonly ModeResultStatus[]; fields: readonly ModeResultRequiredField[] }
> = {
  code: {
    statuses: ["ok", "error", "paused", "truncated"],
    fields: ["callsCount", "writesCount", "tools"],
  },
  doc: { statuses: ["ok", "warning", "error"], fields: ["documents"] },
  data: { statuses: ["ok", "warning", "error"], fields: ["columns", "rows", "totalRows"] },
};

/** One file a document-mode result made, changed, read or checked. */
const ModeResultDocumentSchema = z.object({
  fileId: Id.optional(),
  name: z.string(),
  mimeType: z.string().optional(),
  version: z.number().int().positive().optional(),
  pages: z.number().int().positive().optional(),
  size: z.number().int().nonnegative().optional(),
  contentUrl: z.string().optional(),
  action: z.enum(["created", "patched", "exported", "inspected", "checked"]),
});

/** One file a data-mode result wrote beside its preview table. */
const ModeResultFileSchema = z.object({
  fileId: Id.optional(),
  name: z.string(),
  mimeType: z.string().optional(),
  version: z.number().int().positive().optional(),
  contentUrl: z.string().optional(),
});

/** A spreadsheet cell as the sheet holds it: text, a number, a flag, or empty. */
const ModeResultCell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/**
 * The card that ends a document or data mode turn, and a code-mode turn's own summary. Each mode
 * fills its own fields, so a `mode` switch gives the card its shape; `superRefine` requires the
 * fields that mode cannot end without.
 */
export const ModeResultBlockSchema = z
  .object({
    kind: z.literal("mode_result"),
    mode: ModeResultMode,
    /** The card's heading; clients word one from the mode when it is absent. */
    title: z.string().optional(),
    status: ModeResultStatus,
    /** The code-mode script's own counters, and its saved and returned output. */
    callsCount: z.number().int().nonnegative().optional(),
    writesCount: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    tools: z.array(z.string()).max(MODE_RESULT_MAX_TOOLS).optional(),
    /** The tool whose failure ended the script, when the runtime named it; one of `tools`. */
    failedTool: z.string().optional(),
    /** The calls each of `tools` made, in the same order; absent on results stored before counts. */
    toolCounts: z.array(z.number().int().positive()).max(MODE_RESULT_MAX_TOOLS).optional(),
    savedCommands: z.array(z.string()).max(MODE_RESULT_LIST_MAX).optional(),
    returnPreview: z.string().optional(),
    outputPreview: z.string().optional(),
    error: z.string().optional(),
    /** The document-mode template it followed and the files it touched. */
    templateName: z.string().optional(),
    documents: z.array(ModeResultDocumentSchema).max(MODE_RESULT_LIST_MAX).optional(),
    /** The template and content checks the document passed, failed, or was warned about. */
    check: z
      .object({
        ok: z.boolean(),
        errors: z.array(z.string()).max(MODE_RESULT_LIST_MAX),
        warnings: z.array(z.string()).max(MODE_RESULT_LIST_MAX),
      })
      .optional(),
    /** The data-mode source it read and the columns and rows it kept. */
    sourceName: z.string().optional(),
    columns: z.array(z.string()).max(MODE_RESULT_LIST_MAX).optional(),
    rows: z.array(z.record(z.string(), ModeResultCell)).max(MODE_RESULT_PREVIEW_ROWS).optional(),
    totalRows: z.number().int().nonnegative().optional(),
    truncated: z.boolean().optional(),
    summary: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    /** The formula check a spreadsheet passed, and the errors it reported. */
    formulaCheck: z
      .object({ ok: z.boolean(), errors: z.array(z.string()).max(MODE_RESULT_LIST_MAX) })
      .optional(),
    files: z.array(ModeResultFileSchema).max(MODE_RESULT_LIST_MAX).optional(),
  })
  .superRefine((block, ctx) => {
    const rules = MODE_RESULT_RULES[block.mode];
    if (!rules.statuses.includes(block.status)) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: `a ${block.mode} result ends as ${rules.statuses.join(", ")}`,
      });
    }
    for (const field of rules.fields) {
      if (block[field] === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `a ${block.mode} result carries ${field}`,
        });
      }
    }
  });
export type ModeResultBlock = z.infer<typeof ModeResultBlockSchema>;

export const MessageBlock = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("card"),
    lines: z.array(z.object({ k: z.string(), v: z.string() })),
  }),
  z.object({
    kind: z.literal("ask"),
    text: z.string(),
    approvalEffectId: Id.optional(),
    instructionUpdate: z
      .object({
        botId: Id,
        before: z.string(),
        after: z.string(),
        reason: z.string(),
        undoVersionId: Id.optional(),
      })
      .optional(),
    /** A settings change made from chat; undo writes `before` back while `after` still holds. */
    settingsUpdate: z
      .object({ botId: Id, before: BotSettingsValuesSchema, after: BotSettingsValuesSchema })
      .optional(),
    detail: z.string().optional(),
    detailFormat: z.enum(["text", "code"]).optional(),
    /** The board ticket this single decision is about; answering it resolves the ticket too. */
    ticketRef: z.string().optional(),
    /** On a payment card, the order as the page shows it, drawn as a receipt in place of `detail`. */
    receipt: AskReceipt.optional(),
    input: z.enum(["text", "secret"]).optional(),
    /** Why the secret is needed; drives field label on the masked card. */
    purpose: SecretAskPurpose.optional(),
    // Records what the runtime could produce under either deployment mode, so
    // an ask persisted before an owner toggles the private-HTTP flag still
    // validates on replay.
    credential: botSecretDestinationSchema({ allowPrivateHttpOrigin: true }).optional(),
    /** A texted or emailed code for this site's page; answered once, never saved. */
    oneTimeCode: OneTimeCodeTarget.optional(),
    /** On a login card, the saved login this card replaces and the site it is saved for. */
    replaces: z.object({ id: z.string().max(64), origin: z.string().max(2048) }).optional(),
    /** The fields a login card asks for, by label; absent means DEFAULT_LOGIN_FIELD_LABELS. */
    loginFields: LoginFieldLabels.optional(),
    /** On a login card in a shared Space: the site stays signed in for everyone in it. */
    sharedBrowser: z.literal(true).optional(),
    /** On a fetch approval, the site an "always" answer allows. */
    site: z.string().optional(),
    status: z.enum(["pending", "answered"]).optional(),
    answer: z.string().optional(),
    /** Composer message that durably records this answer; absent on older or card-only replies. */
    answerMessageId: z.string().optional(),
    /** A secret request the user dismissed instead of answering. */
    dismissed: z.literal(true).optional(),
    /** A login the user used for this run only instead of saving it. */
    remembered: z.literal(false).optional(),
    actions: z.array(AskActionSchema).optional(),
    /** Batch triage: independent decisions in one ask; answered together with one `threads.answer`. */
    items: z.array(AskItemSchema).optional(),
  }),
  z.object({
    kind: z.literal("choice"),
    question: z.string(),
    subtitle: z.string().optional(),
    options: z.array(z.object({ id: z.string(), letter: z.string(), label: z.string() })),
    /** Set once the user picks an option; renders the picker as answered. */
    answerId: z.string().optional(),
  }),
  z.object({
    /** Inline app authorization card: logo, name, one-line
        description, and an Authorize button that flips to connected. */
    kind: z.literal("app_connect"),
    /** Absent on cards stored before connector ids; the server reads those as its default. */
    connectorId: z.string().optional(),
    provider: z.string(),
    name: z.string(),
    description: z.string(),
    logo: z.string().nullable(),
    status: z.enum(["pending", "connected"]),
  }),
  z.object({
    kind: z.literal("connect"),
    name: z.string(),
    initial: z.string(),
    color: z.string(),
    status: z.enum(["pending", "connected"]),
  }),
  z.object({
    kind: z.literal("computer"),
    state: z.string(),
    text: z.string(),
  }),
  z.object({
    /** Transcript card left in the thread when the bot hangs up a voice call. */
    kind: z.literal("voice_call"),
    /** Absent when the call had no client nonce to derive an id from. */
    callId: z.string().optional(),
    title: z.string(),
    farewell: z.string(),
    /** Connected time the caller's client measured; absent when the bot hung up. */
    durationSeconds: z.number().int().nonnegative().optional(),
  }),
  z.object({
    /** The bot is calling the user; the card tracks the call from ringing to its outcome. */
    kind: z.literal("call_request"),
    callId: z.string(),
    /** Why the bot is calling, shown on the incoming call. */
    reason: z.string(),
    /** The bot's first spoken sentence once the user answers. */
    opening: z.string(),
    status: z.enum(["ringing", "answered", "declined", "missed"]),
    expiresAt: z.string(),
    /** Connected time the user's client measured after answering. */
    durationSeconds: z.number().int().nonnegative().optional(),
  }),
  z.object({ kind: z.literal("meta"), text: z.string() }),
  /**
   * A routine was created, changed, switched on or off, or deleted. The name only, never the
   * prompt, and no `text` field on purpose: clients word the row, and the model never sees it.
   */
  z.object({
    kind: z.literal("routine_event"),
    change: RoutineEventChange,
    name: z.string().max(200),
  }),
  /**
   * Marks a user message as what woke the bot (a webhook, an email, a chat message). Its text
   * block is the bot's full prompt, so chats, previews and search leave the message out.
   */
  z.object({ kind: z.literal("delivery") }),
  z.object({
    kind: z.literal("progress"),
    text: z.string(),
    /** Provider-generated tool status rather than assistant-authored narration. */
    activity: z.literal(true).optional(),
    pendingToolNames: z.array(z.string()).optional(),
    pendingToolDetails: z.array(z.string().nullable()).optional(),
    pendingToolSkills: z.array(z.array(z.string()).nullable()).optional(),
    pendingToolTimings: z
      .array(
        z
          .object({
            startedAtMs: z.number().int().nonnegative().optional(),
            attempt: z.number().int().positive().optional(),
            forkedFromStep: z.number().int().nonnegative().optional(),
          })
          .nullable(),
      )
      .optional(),
  }),
  z.object({
    /** The reasoning a model streamed before answering, kept to its first few lines. */
    kind: z.literal("thinking"),
    /** Wall time the model spent on that reasoning stream. */
    durationMs: z.number().int().nonnegative(),
    lines: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("steps"),
    steps: z.array(
      z.object({
        label: z.string(),
        count: z.number().int().positive(),
        /** Short redacted summary of what the call targeted (URL, path, query, command). */
        detail: z.string().optional(),
        /** Skill names read or invoked by this step. */
        skills: z.array(z.string()).optional(),
        /** What the bot wrote just before this step, kept out of its reply. */
        note: z.string().optional(),
        /** Elapsed duration of this step in milliseconds. */
        durationMs: z.number().int().nonnegative().optional(),
        /** Epoch timestamp (ms) when this step began executing. */
        startedAtMs: z.number().int().nonnegative().optional(),
        /** Attempt number (1-indexed) this step belongs to after one or more rewinds. */
        attempt: z.number().int().positive().optional(),
        /** Index of the step in the timeline where this retry branch forked off. */
        forkedFromStep: z.number().int().nonnegative().optional(),
        /** Live execution state for this step. */
        status: z.enum(["running", "done", "failed", "stopped"]).optional(),
        /** How many of this step's calls succeeded, failed, or were stopped before finishing. */
        outcomes: z
          .object({
            succeeded: z.number().int().positive().optional(),
            failed: z.number().int().positive().optional(),
            stopped: z.number().int().positive().optional(),
          })
          .optional(),
      }),
    ),
    durationMs: z.number().int().nonnegative().optional(),
    /** Accumulated run cost in USD across billed turns for this steps block. */
    costUsd: z.number().nonnegative().optional(),
    /** Effective model identifier used for the run. */
    modelId: z.string().optional(),
    /** Provider id for the run's active model (for display labeling). */
    modelProvider: z.string().optional(),
    /** Highest attempt number reached across checkpoint rewinds for this run. */
    attempts: z.number().int().positive().optional(),
    /** Terminal run outcome recorded on the steps block. */
    status: z.enum(["completed", "stopped", "failed"]).optional(),
    /** Deduplicated skill names read or invoked during this run. */
    skills: z.array(z.string()).optional(),
  }),
  z.object({
    kind: z.literal("subagent"),
    agentId: z.string(),
    name: z.string(),
    task: z.string(),
    status: z.enum(["running", "completed", "failed"]),
    progress: z.string().optional(),
    result: z.string().optional(),
  }),
  z.object({
    kind: z.literal("child_bot"),
    botId: z.string(),
    name: z.string(),
    status: z.enum(["created", "archived", "deleted"]),
  }),
  /** A job a tool started elsewhere, from the card the tool's own result carried. */
  ToolCardSchema,
  z.object({
    /** Compact card for a remote cloud coding agent (not the bot computer). */
    kind: z.literal("cloud_agent"),
    agentId: z.string(),
    title: z.string(),
    status: z.enum(["running", "finished", "failed", "cancelled", "expired"]),
    url: z.string(),
    branch: z.string().optional(),
    prUrl: z.string().optional(),
    latestRunId: z.string().optional(),
  }),
  z.object({
    kind: z.literal("skill_draft"),
    skillId: Id,
    name: z.string(),
    goal: z.string(),
    playbook: z.object({
      whenToUse: z.string(),
      inputs: z.array(z.string()),
      steps: z.array(z.string()),
      howToCheck: z.string(),
      whatToReturn: z.string(),
      approvalBoundaries: z.string(),
      failureHandling: z.string(),
    }),
    status: z.enum(["draft", "saved"]),
  }),
  ChartBlock,
  ModeResultBlockSchema,
  z.object({
    /** Approval card for an agent-created MCP server. The user completes the
        OAuth popup (or confirms no authorization is needed) in the UI. The
        status persists so the card renders its decision after a remount. */
    kind: z.literal("mcp_approval"),
    name: z.string(),
    serverId: Id,
    transport: McpTransportSchema,
    endpoint: z.string().nullable(),
    needsOAuth: z.boolean(),
    status: z.enum(["pending", "connected", "dismissed"]).default("pending"),
  }),
  z.object({
    kind: z.literal("import_setup"),
    items: z.array(AgentImportSetupItemSchema),
    /** Set on checklists an earlier Undo retired, with `items` emptied; it is then hidden. */
    undone: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("image"),
    /** Explicit visual input requested by a confirmation-aware client. */
    imageHandling: z.literal("confirm").optional(),
    artifactId: Id,
    mimeType: z.string(),
    name: z.string(),
  }),
  z.object({
    kind: z.literal("file"),
    artifactId: Id,
    mimeType: z.string(),
    name: z.string(),
    size: z.number().int().nonnegative(),
  }),
  z.object({
    /**
     * An MCP server's app showing one tool call. The app's HTML is a hidden artifact; the
     * arguments and result are what its view receives, the result as the bot got it (credentials
     * redacted).
     */
    kind: z.literal("app"),
    artifactId: Id,
    server: z.string().max(200),
    tool: z.string().max(200),
    toolArguments: z.record(z.string(), z.any()),
    toolResult: z.record(z.string(), z.any()),
    csp: McpAppCspSchema.optional(),
    prefersBorder: z.boolean().optional(),
  }),
  z.object({
    /** A page the bot saved. Title and version are as sent; read the page for its latest. */
    kind: z.literal("page"),
    pageId: Id,
    version: z.number().int().positive(),
    title: z.string().max(PAGE_TITLE_MAX_LENGTH),
  }),
  z.object({
    kind: z.literal("handoff"),
    fromBotId: Id,
    toBotId: Id,
    text: z.string(),
    /** Links ownership transfers in one user-started group turn. */
    hop: z.number().int().positive().optional(),
  }),
  z.object({
    /** A group-chat message delivered into a member bot's own thread. */
    kind: z.literal("channel_message"),
    provider: z.string(),
    /** Per-message network when a provider spans multiple transports. */
    transport: z.string().optional(),
    channelId: Id,
    fromAddress: z.string(),
    fromLabel: z.string(),
    text: z.string(),
    hop: z.number().int().nonnegative().optional(),
  }),
  z.object({
    /** Shown in the sending bot's own chat, so the user can see what it sent. */
    kind: z.literal("bot_message_sent"),
    toBotId: Id,
    toBotName: z.string(),
    text: z.string(),
    intent: BotMessageIntent.optional(),
    /** The relevance check on this message before it was delivered; absent when no check ran. */
    gate: z
      .object({
        verdict: z.enum(["on_role", "unsure", "unchecked"]),
        confidence: z.number().min(0).max(1).optional(),
      })
      .optional(),
  }),
  z.object({
    /**
     * A message from an agent outside the Space (a coding agent, a script) that reached this bot
     * over its webhook: shown as a chip naming that agent, never as one of the Space's bots.
     */
    kind: z.literal("agent_message_received"),
    agentName: z.string().max(80),
    text: z.string(),
  }),
  z.object({
    /** Delivered into the receiving bot's own chat as the prompt that woke it. */
    kind: z.literal("bot_message_received"),
    fromBotId: Id,
    fromBotName: z.string(),
    text: z.string(),
    intent: BotMessageIntent.optional(),
    /** Sender-thread echo this delivery answers, when applicable. */
    returnToMessageId: Id.optional(),
    /** Links in a bot-started chain; absent when a person started it. */
    hop: z.number().int().nonnegative().optional(),
    /**
     * Set on the answer that declines the request this bot sent. `ownerBotId` names the teammate
     * whose area covers it, when a teammate does; absent when none does.
     */
    declined: z
      .object({ ownerBotId: Id.optional(), ownerBotName: z.string().optional() })
      .optional(),
    /** Set once a decline has redirected this request; no bot may redirect it again. */
    redirected: z.literal(true).optional(),
  }),
]);
export type MessageBlock = z.infer<typeof MessageBlock>;

/** One call a reply kept for the bot's later turns: what it was sent and what came back. */
export const ToolStepCallSchema = z.object({
  /** The call's arguments as JSON. */
  arguments: z.string().optional(),
  result: z.string().optional(),
  /** The screenshot the call returned, kept as a hidden artifact runs read. */
  image: z.object({ artifactId: z.string() }).optional(),
  /** The call ended in an error; its result is that error. */
  failed: z.literal(true).optional(),
});
export type ToolStepCall = z.infer<typeof ToolStepCallSchema>;

/**
 * What a bot reply's tool calls were sent and returned, for its later runs to replay. Stored
 * encrypted beside the message, never in its blocks, so clients never receive it. One entry per
 * step of the message's steps blocks, in order; null for a step whose calls were not all kept.
 */
export const ToolHistorySchema = z.object({
  steps: z.array(z.object({ tool: z.string(), calls: z.array(ToolStepCallSchema) }).nullable()),
});
export type ToolHistory = z.infer<typeof ToolHistorySchema>;
/** A step as a run replays it: what the UI shows, with its tool and kept calls when it has them. */
export type HistoryToolStep = Extract<MessageBlock, { kind: "steps" }>["steps"][number] & {
  tool?: string;
  calls?: ToolStepCall[];
};
