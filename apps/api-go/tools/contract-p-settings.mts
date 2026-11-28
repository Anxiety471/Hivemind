/**
 * Lane P: the DB-only settings leftovers — memory.roamer/setRoamer (here), then
 * memory.systemPrompt/setSystemPrompt, approvalRules.remove, pages.get, threads.helperGet and
 * usage.breakdown.
 *
 * The roamer cases drive the two JSON columns through readJsonColumn's contract: a value the
 * schema accepts keeps only its declared keys, a value it refuses answers [] (never a 500), and a
 * row outside the schema's own bounds (an interval of 5 minutes) fails the whole call. The
 * database comparison reads the columns verbatim, so both sides must store identical JSON.
 */
import { rm, writeFile } from "node:fs/promises";
import { EncryptedSecretStore } from "../../../packages/adapters/src/secrets/secrets.js";
import type { Case, Seeded } from "./contract.mts";
import { CONTRACT_ENCRYPTION_KEY } from "./contract-key.mts";

type System = any;

const FIXED = new Date("2026-01-02T03:04:05.000Z");
const LATER = new Date("2026-03-01T00:00:00.000Z");

export function lanePSettingsCases(system: System): Case[] {
  const roamer =
    (data: Record<string, unknown>) =>
    async (seeded: Seeded) => {
      await system.memoryRoamerSettings.create({ data: { userId: seeded.userId, ...data } });
    };
  return [
    { name: "p-roamer-absent", procedure: "memory.roamer", input: {} },
    {
      name: "p-roamer-stored",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({
        enabled: true,
        intervalMinutes: 90,
        lastRunAt: FIXED,
        lastError: "boom",
        lastChanges: 4,
        lastModel: "openai/gpt",
        lastFailures: [
          { kind: "bot", id: "f1", name: "Bot", error: "e", extra: "stripped" },
          { kind: "shared", id: "f2", name: "Shared", error: "e2" },
        ],
        lastReport: [
          {
            kind: "skills",
            id: "s1",
            name: "Skills",
            status: "ok",
            model: "openai/gpt",
            inputHash: "hash",
            changes: [
              {
                command: "memory.write",
                scope: "user",
                path: "A.md",
                action: "write",
                beforeBytes: 0,
                afterBytes: 9,
                created: true,
                extra: 1,
              },
              { scope: "bot", path: "MEMORY.md", action: "append", beforeBytes: 4, afterBytes: 12 },
            ],
            checkedAt: "2026-01-02T03:04:05.000Z",
            junk: true,
          },
          { kind: "bot", id: "b1", name: "Bot", status: "failed", error: "nope", changes: [], checkedAt: "2026-01-02T03:04:05.000Z" },
        ],
        retryAt: LATER,
        retryAttempt: 2,
      }),
    },
    {
      name: "p-roamer-json-fallback",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({
        enabled: false,
        lastFailures: { not: "an array" },
        lastReport: [{ kind: "bogus" }, { kind: "bot", id: "b", name: "n", status: "ok", changes: [], checkedAt: "x" }],
      }),
    },
    {
      name: "p-roamer-output-invalid-interval",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({ enabled: true, intervalMinutes: 5 }),
    },
    {
      name: "p-roamer-output-invalid-counter",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({ enabled: true, retryAttempt: -1 }),
    },
    {
      name: "p-set-roamer-create-default-interval",
      procedure: "memory.setRoamer",
      input: { enabled: true },
    },
    {
      name: "p-set-roamer-create-min-interval",
      procedure: "memory.setRoamer",
      input: { enabled: false, intervalMinutes: 15 },
    },
    {
      name: "p-set-roamer-max-interval",
      procedure: "memory.setRoamer",
      input: { enabled: true, intervalMinutes: 10080 },
    },
    {
      name: "p-set-roamer-update-keeps-the-last-pass",
      procedure: "memory.setRoamer",
      input: { enabled: false, intervalMinutes: 15 },
      seed: roamer({
        enabled: true,
        intervalMinutes: 60,
        lastRunAt: FIXED,
        lastError: "kept",
        lastChanges: 3,
        lastModel: "openai/gpt",
        lastFailures: [{ kind: "bot", id: "f1", name: "Bot", error: "e" }],
        lastReport: [],
        retryAt: LATER,
        retryAttempt: 3,
      }),
    },
    {
      name: "p-set-roamer-unknown-keys-stripped",
      procedure: "memory.setRoamer",
      input: { enabled: true, extra: "x" },
    },
    { name: "p-set-roamer-invalid-missing-enabled", procedure: "memory.setRoamer", input: { intervalMinutes: 15 } },
    { name: "p-set-roamer-invalid-enabled-type", procedure: "memory.setRoamer", input: { enabled: "no" } },
    { name: "p-set-roamer-invalid-below-min", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 14 } },
    { name: "p-set-roamer-invalid-above-max", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 10081 } },
    { name: "p-set-roamer-invalid-fraction", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 15.5 } },
    { name: "p-set-roamer-invalid-null", procedure: "memory.setRoamer", input: null },
    { name: "p-set-roamer-invalid-no-input", procedure: "memory.setRoamer", input: undefined },
    ...systemPromptCases(system),
    ...approvalRemoveCases(system),
    ...pageGetCases(system),
  ];
}

const PAGE_OLD = new Date(Date.UTC(2022, 4, 1));
const pageStore = new EncryptedSecretStore(CONTRACT_ENCRYPTION_KEY);
const sealContext = {
  operationId: "seed",
  traceId: "seed",
  userId: "seed",
  spaceId: "seed",
  signal: new AbortController().signal,
} as never;

function pageGetCases(system: System): Case[] {
  const addPage = async (
    seeded: Seeded,
    id: string,
    extra: Record<string, unknown> = {},
  ) => {
    await system.page.create({
      data: {
        id,
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        title: "Contract page",
        visibility: "private",
        currentVersion: 1,
        createdAt: PAGE_OLD,
        updatedAt: PAGE_OLD,
        ...extra,
      },
    });
  };
  const addVersion = (pageId: string, version: number, code: string) => async () => {
    await system.pageVersion.create({
      data: { pageId, version, title: "Contract page", source: "<p>source</p>", code, createdAt: PAGE_OLD },
    });
  };
  const addShare = async (seeded: Seeded, id: string, plaintext: string) => {
    const ciphertext = (
      await pageStore.put(plaintext, sealContext, {
        recordId: id,
      })
    ).ciphertext;
    return system.secret.create({
      data: {
        id,
        userId: seeded.userId,
        spaceId: seeded.spaces[0],
        kind: "page_share",
        ciphertext,
      },
    });
  };
  // The page every versioned case reads; its ids are literal so the case input can name them.
  const pageID = "p-page-get-default-page";
  const versionedPage = async (seeded: Seeded) => {
    await addPage(seeded, pageID, { currentVersion: 2 });
    await addVersion(pageID, 1, "code-v1")();
    await addVersion(pageID, 2, "code-v2")();
  };
  return [
    {
      name: "p-page-get-default",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: versionedPage,
    },
    {
      name: "p-page-get-version-one",
      procedure: "pages.get",
      input: { pageId: pageID, version: 1 },
      seed: versionedPage,
    },
    {
      name: "p-page-get-version-missing",
      procedure: "pages.get",
      input: { pageId: pageID, version: 2 },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    { name: "p-page-get-missing", procedure: "pages.get", input: { pageId: "no-such-page" } },
    {
      name: "p-page-get-other-space",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { spaceId: seeded.spaces[1] });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-other-user",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await addPage(seeded, pageID, { userId: `${seeded.userId}-other` });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-pinned-and-private",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { pinnedAt: PAGE_OLD });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-live",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-live-share", "share-token");
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-private-hides-it",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-private-share", "share-token");
        await addPage(seeded, pageID, { visibility: "private", shareSecretId: secret.id });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-not-requested",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-unused-share", "share-token");
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-unreadable-hides-the-link",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-broken-share", "share-token");
        await system.secret.update({ where: { id: secret.id }, data: { ciphertext: "not-a-sealed-value" } });
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-owner-name-and-image",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await system.user.update({
          where: { id: seeded.userId },
          data: { name: "Renamed Owner", image: "https://example.test/avatar.png" },
        });
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-extra-key",
      procedure: "pages.get",
      input: { pageId: pageID, extra: 1 },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    { name: "p-page-get-invalid-missing-page-id", procedure: "pages.get", input: {} },
    { name: "p-page-get-invalid-empty-page-id", procedure: "pages.get", input: { pageId: "" } },
    { name: "p-page-get-invalid-version-zero", procedure: "pages.get", input: { pageId: "x", version: 0 } },
    { name: "p-page-get-invalid-version-fraction", procedure: "pages.get", input: { pageId: "x", version: 1.5 } },
    { name: "p-page-get-invalid-link-type", procedure: "pages.get", input: { pageId: "x", link: "yes" } },
    { name: "p-page-get-invalid-null", procedure: "pages.get", input: null },
  ];
}

/** Writes or removes the operator-instructions file both sides read per call. */
function operatorFile(text: string | null) {
  return async () => {
    const path = process.env.RAKAZO_RUN_INSTRUCTIONS_FILE;
    if (!path) throw new Error("RAKAZO_RUN_INSTRUCTIONS_FILE is not set");
    if (text === null) await rm(path, { force: true });
    else await writeFile(path, text);
  };
}

const OPERATOR = "Contract operator instructions.\n";

function systemPromptCases(system: System): Case[] {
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
  ];
}

function approvalRemoveCases(system: System): Case[] {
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
