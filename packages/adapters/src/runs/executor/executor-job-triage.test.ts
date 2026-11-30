import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "../../computers/computer-lifecycle.js";
import { withModelRoles } from "../../models/model-roles.test-support.js";
import { serializeModelSecret } from "../../models/model-secret.js";
import type { JobTriage, JobTriageAnswers, JobTriager } from "../assembly/job-triage.js";
import { createRunExecutor } from "./executor.js";

vi.mock("../../computers/computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  waitForRunComputerLease: async () => null,
  acquireDedicatedScreenLeaseFence: async (
    _prisma: unknown,
    input: { computerId: string; botId: string; runId: string },
  ) => ({ ...input, fence: 7 }),
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
  renewComputerExecutionLease: async () => true,
}));
// The deployment's decision key; which key a check uses is covered by decision-checker's tests.
vi.mock("../../decisions/decision-checker.js", () => ({
  decisionChecker: async () => ({ provider: "typesafe", model: "jev-1.14.0", apiKey: "fake" }),
}));

const USER_ID = "user-1";
const MAIN = { provider: "openrouter", modelId: "openai/gpt-6" };
const LIGHT = { provider: "anthropic", modelId: "claude-haiku-5" };
const stamp = new Date("2026-08-30T00:00:00.000Z");

const connection = (provider: string, secretId: string) => ({
  id: `credential-${provider}`,
  userId: USER_ID,
  provider,
  label: provider,
  secretId,
  supportsImages: false,
  createdAt: stamp,
  updatedAt: stamp,
});
const plaintexts: Record<string, string> = {
  "secret-main": serializeModelSecret({ kind: "api_key", key: "fake-main-key" }),
  "secret-light": serializeModelSecret({ kind: "api_key", key: "fake-light-key" }),
};

function triager(answers: JobTriageAnswers | undefined) {
  const triage = vi.fn<JobTriager["triage"]>(async (input) =>
    answers
      ? ({ rubric: "test", model: "jev-1.14.0", ms: 12, answers, keys: input.keys } as JobTriage)
      : undefined,
  );
  return { triage };
}

/** Runs one person's turn for a member with MAIN as the main model and LIGHT for quick replies. */
async function runTurn(options: {
  answers: JobTriageAnswers | undefined;
  lightRole?: boolean;
  botModel?: boolean;
}) {
  const run: Record<string, unknown> = {
    id: "run-1",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    spaceId: "space-1",
    userId: USER_ID,
    status: "queued",
    trigger: "user",
    leaseFence: 0,
  };
  const credentials = [
    connection(MAIN.provider, "secret-main"),
    connection(LIGHT.provider, "secret-light"),
  ];
  const secrets = ["secret-main", "secret-light"].map((id) => ({
    id,
    userId: USER_ID,
    spaceId: null,
    kind: "model",
    ciphertext: `cipher-${id}`,
  }));
  const tx = {
    userModelCredential: {
      findFirst: vi.fn(
        async (args: { where: { id: string } }) =>
          credentials.find((row) => row.id === args.where.id) ?? null,
      ),
      count: vi.fn(async () => 0),
    },
    userVoiceCredential: { count: vi.fn(async () => 0) },
    $executeRaw: vi.fn(async () => 0),
    secret: {
      findFirst: vi.fn(
        async (args: { where: { id: string } }) =>
          secrets.find((row) => row.id === args.where.id) ?? null,
      ),
      findUnique: vi.fn(
        async (args: { where: { id: string } }) =>
          secrets.find((row) => row.id === args.where.id) ?? null,
      ),
      update: vi.fn(async () => null),
    },
  };
  let request: AgentRunRequest | undefined;
  const runtimeRun = vi.fn(async function* (next: AgentRunRequest) {
    request = next;
    yield { type: "done" as const, text: "Done" };
  });
  const prisma = withModelRoles(
    {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      user: { findUnique: vi.fn(async () => null) },
      space: { findUnique: vi.fn(async () => null) },
      spaceMember: { findUnique: async () => ({ id: "member-1" }) },
      run: {
        findUnique: vi.fn(async () => run),
        findUniqueOrThrow: vi.fn(async () => run),
        findFirst: vi.fn(async () => ({
          bot: { notifyOnFinish: false },
          thread: { groupId: null },
        })),
        updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(run, data);
          return { count: 1 };
        }),
      },
      chatGroup: { findMany: vi.fn(async () => []) },
      bot: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: "bot-1",
          name: "Assistant",
          title: "Assistant",
          description: "Test assistant",
          modelProvider: options.botModel ? MAIN.provider : null,
          modelId: options.botModel ? MAIN.modelId : null,
          thinkingLevel: null,
          computerId: "computer-1",
          computerSwitching: false,
          memoryScope: null,
          computer: { id: "computer-1", scope: "dedicated" },
        })),
        findMany: vi.fn(async () => []),
      },
      attempt: {
        create: vi.fn(async () => ({ id: "attempt-1" })),
        findMany: vi.fn(async () => []),
        update: vi.fn(),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      thread: {
        findUniqueOrThrow: vi.fn(async () => ({
          id: "thread-1",
          groupId: null,
          historyCompactionSummary: null,
          historyCompactedUpToSeq: null,
          nextMessageSeq: 2,
        })),
      },
      message: {
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
      },
      task: { findUniqueOrThrow: vi.fn(async () => ({ id: "task-1", prompt: "thanks!" })) },
      computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
      connection: { findMany: vi.fn(async () => []) },
      userModelPreference: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
      },
      userModelCredential: {
        findMany: vi.fn(
          async ({ where }: { where: { userId?: string; provider?: string | { in: string[] } } }) =>
            credentials.filter(
              (row) =>
                row.userId === where.userId &&
                (where.provider === undefined ||
                  (typeof where.provider === "string"
                    ? where.provider === row.provider
                    : where.provider.in.includes(row.provider))),
            ),
        ),
        findFirst: vi.fn(async () => null),
      },
      secret: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(
          async (args: { where: { id: string } }) =>
            secrets.find((row) => row.id === args.where.id) ?? null,
        ),
      },
      deploymentSettings: { findUnique: vi.fn(async () => null) },
      taughtSkill: { findMany: vi.fn(async () => []) },
      vaultCredential: { findMany: vi.fn(async () => []) },
      agentSkill: { findMany: vi.fn(async () => []) },
      scratchpadItem: { findMany: vi.fn(async () => []) },
      externalEffect: { findMany: vi.fn(async () => []) },
      userActionApprovalRule: { findMany: vi.fn(async () => []) },
      userActionAutoReviewPreference: { findUnique: vi.fn(async () => null) },
      artifact: { findMany: vi.fn(async () => []) },
    },
    [
      { userId: USER_ID, role: "main", position: 0, thinkingLevel: null, ...MAIN },
      ...(options.lightRole === false
        ? []
        : [{ userId: USER_ID, role: "light", position: 0, thinkingLevel: "low", ...LIGHT }]),
    ],
  );
  Object.assign(tx, {
    $queryRaw: vi.fn(async () => []),
    space: { findUnique: vi.fn(async () => null) },
    run: prisma.run,
  });
  const jobTriager = triager(options.answers);
  const executor = createRunExecutor({
    prisma,
    billingEnabled: false,
    secretStore: {
      load: vi.fn(async (_ciphertext: string, secretId: string) => plaintexts[secretId]),
      put: vi.fn(async () => ({ ciphertext: "sealed-marker" })),
      delete: vi.fn(async () => undefined),
    },
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox: {
      describe: () => ({ capabilities: { graphical: false } }),
      listFiles: vi.fn(async () => []),
      readFile: vi.fn().mockRejectedValue(new Error("missing")),
      exportWorkspace: vi.fn(async function* () {
        yield* [];
      }),
    },
    home: { commit: vi.fn(async () => "fixture-revision") },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: { resolve: async () => null },
    events: { append: vi.fn(async () => undefined), finalizeRun: vi.fn(async () => ({})) },
    jobs: { enqueue: vi.fn(async () => undefined) },
    jobTriager,
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun("run-1", "worker-1");
  await vi.waitFor(() => expect(run.jobTriage ?? null).not.toBeNull());
  return { request, run, jobTriager };
}

describe("a triaged turn", () => {
  it("runs a likely quick reply on the member's Quick replies model and stores why", async () => {
    const { request, run, jobTriager } = await runTurn({ answers: { quick_reply: 0.95 } });

    expect(jobTriager.triage).toHaveBeenCalledOnce();
    expect(request?.model).toMatchObject({
      provider: LIGHT.provider,
      id: LIGHT.modelId,
      apiKey: "fake-light-key",
      thinkingLevel: "low",
    });
    expect(run.jobTriage).toMatchObject({
      answers: { quick_reply: 0.95 },
      actions: { light: true },
    });
  });

  it("keeps the main model and raises its effort for a hard request", async () => {
    const { request, run } = await runTurn({ answers: { quick_reply: 0.1, deep_reasoning: 0.9 } });

    expect(request?.model).toMatchObject({
      provider: MAIN.provider,
      id: MAIN.modelId,
      thinkingLevel: "high",
    });
    expect(run.jobTriage).toMatchObject({ actions: { raiseEffort: true } });
  });

  it("keeps a bot's own model, and the main model when no Quick replies model is set", async () => {
    const named = await runTurn({ answers: { quick_reply: 0.95 }, botModel: true });
    expect(named.request?.model).toMatchObject({ provider: MAIN.provider, id: MAIN.modelId });

    const unset = await runTurn({ answers: { quick_reply: 0.95 }, lightRole: false });
    expect(unset.request?.model).toMatchObject({ provider: MAIN.provider, id: MAIN.modelId });
    expect(unset.run.jobTriage).toMatchObject({ actions: {} });
  });
});
