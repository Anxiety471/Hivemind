/**
 * Lane P: memory.systemPrompt/setSystemPrompt and approvalRules.remove, split out of
 * contract-p-settings.mts so neither file passes the source-line limit.
 */
import { rm, writeFile } from "node:fs/promises";
import type { Case, Seeded } from "./contract.mts";

type System = any;

function operatorFile(text: string | null) {
  return async () => {
    const path = process.env.RAKAZO_RUN_INSTRUCTIONS_FILE;
    if (!path) throw new Error("RAKAZO_RUN_INSTRUCTIONS_FILE is not set");
    if (text === null) await rm(path, { force: true });
    else await writeFile(path, text);
  };
}

const OPERATOR = "Contract operator instructions.\n";

export function systemPromptCases(system: System): Case[] {
  const setSpaceAppend = (append: string) => async (seeded: Seeded) => {
    await system.space.update({ where: { id: seeded.spaces[0] }, data: { systemPromptAppend: append } });
  };
  return [
    {
      name: "p-system-prompt-defaults",
      procedure: "memory.systemPrompt",
      input: {},
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-system-prompt-no-host-append",
      procedure: "memory.systemPrompt",
      input: {},
      seed: operatorFile(null),
    },
    {
      name: "p-system-prompt-stored-append",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await setSpaceAppend("Be terse.")(seeded);
      },
    },
    {
      name: "p-set-system-prompt-trims",
      procedure: "memory.setSystemPrompt",
      input: { append: "  Keep it short.  " },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-clears",
      procedure: "memory.setSystemPrompt",
      input: { append: " \n\t " },
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await setSpaceAppend("old addition")(seeded);
      },
    },
    {
      name: "p-set-system-prompt-max",
      procedure: "memory.setSystemPrompt",
      input: { append: "a".repeat(8000) },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-too-long",
      procedure: "memory.setSystemPrompt",
      input: { append: "a".repeat(8001) },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-missing",
      procedure: "memory.setSystemPrompt",
      input: {},
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-type",
      procedure: "memory.setSystemPrompt",
      input: { append: 5 },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-null",
      procedure: "memory.setSystemPrompt",
      input: { append: null },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-unknown-keys-stripped",
      procedure: "memory.setSystemPrompt",
      input: { append: "kept", extra: 1 },
      seed: operatorFile(OPERATOR),
    },
    // Origin's Lab list carries doc and data (packages/contracts/src/labs.ts:4); the preview is a
    // function of every feature, so each axis needs a case that would answer the base prompt if
    // Go dropped it.
    {
      name: "p-system-prompt-labs-doc",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["doc"] } });
      },
    },
    {
      name: "p-system-prompt-labs-data",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["data"] } });
      },
    },
    {
      name: "p-system-prompt-labs-codefirst-without-code",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["codeFirst"] } });
      },
    },
    {
      name: "p-system-prompt-labs-all",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({
          where: { id: seeded.userId },
          data: { labs: ["board", "code", "codeFirst", "doc", "data"] },
        });
      },
    },
  ];
}

export function approvalRemoveCases(system: System): Case[] {
  // Rule ids are literal, so the case input can name the row it deletes; the owning ids stay the
  // case's seeded ones, and reset() clears them per case.
  const accountRule = (id: string) => async (seeded: Seeded) => {
    await system.userActionApprovalRule.create({
      data: { id, userId: seeded.userId, effect: "always_allow", matchKind: "tool", matchValue: "bash" },
    });
  };
  const spaceRule = (id: string) => async (seeded: Seeded) => {
    await system.spaceSettingOverride.create({
      data: { spaceId: seeded.spaces[0], userId: seeded.userId, setting: "confirmations" },
    });
    await system.actionApprovalRule.create({
      data: {
        id,
        spaceId: seeded.spaces[0],
        createdByUserId: seeded.userId,
        effect: "deny",
        matchKind: "tool",
        matchValue: "rm",
      },
    });
  };
  return [
    {
      name: "p-approval-remove-account",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-account-rule" },
      seed: accountRule("p-approval-remove-account-rule"),
    },
    {
      name: "p-approval-remove-space",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-space-rule", scope: "space" },
      seed: spaceRule("p-approval-remove-space-rule"),
    },
    {
      name: "p-approval-remove-account-scope-cannot-delete-a-space-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-space-rule-cross", scope: "account" },
      seed: spaceRule("p-approval-remove-space-rule-cross"),
    },
    {
      name: "p-approval-remove-space-scope-cannot-delete-an-account-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-account-rule-cross", scope: "space" },
      seed: accountRule("p-approval-remove-account-rule-cross"),
    },
    {
      name: "p-approval-remove-another-users-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-other-rule" },
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other User",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await system.userActionApprovalRule.create({
          data: {
            id: "p-approval-remove-other-rule",
            userId: `${seeded.userId}-other`,
            effect: "deny",
            matchKind: "tool",
            matchValue: "rm",
          },
        });
      },
    },
    {
      name: "p-approval-remove-missing",
      procedure: "approvalRules.remove",
      input: { id: "missing-rule" },
    },
    {
      name: "p-approval-remove-unknown-keys-stripped",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-unknown-rule", extra: 1 },
      seed: accountRule("p-approval-remove-unknown-rule"),
    },
    {
      name: "p-approval-remove-declines-an-unredactable-id",
      procedure: "approvalRules.remove",
      input: { id: "a caller typed secret sk-live-123" },
      declines: true,
      seed: accountRule("p-approval-remove-account-rule-decline"),
    },
    { name: "p-approval-remove-invalid-missing-id", procedure: "approvalRules.remove", input: {} },
    { name: "p-approval-remove-invalid-empty-id", procedure: "approvalRules.remove", input: { id: "" } },
    { name: "p-approval-remove-invalid-id-type", procedure: "approvalRules.remove", input: { id: 5 } },
    { name: "p-approval-remove-invalid-scope", procedure: "approvalRules.remove", input: { id: "x", scope: "bogus" } },
    { name: "p-approval-remove-invalid-null", procedure: "approvalRules.remove", input: null },
  ];
}
