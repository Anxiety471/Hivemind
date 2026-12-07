/**
 * Lane R-A1: the no-infrastructure account writes.
 *
 *   aiConsent.revoke ................... NOT PORTED (needs aiConsent.status, lane R-B1)
 *   autoReview.set ..................... Go, writable
 *   preferences.adoptTimezone .......... Go, writable
 *   notifications.declineIncomingCall .. Go for the calls-off and no-request NOT_FOUND; a ringing
 *                                        call's settle writes and pushes, so it declines
 *   paymentWallet.status ............... Go for a deployment with no wallet provider (one row
 *                                        read, no write); a pending sign-in's poll declines
 *   paymentWallet.disconnect ........... Go with no provider, or a provider and no connected wallet
 *
 * Writes are never shadowed: each case compares the answer and the post-state rows the two sides
 * leave behind, on separately seeded copies of the same fixture. `declines` pins the handover, so a
 * Go procedure that quietly answered where it must not would fail.
 */
import type { Case, Seeded } from "./contract.mts";

type System = any;

/** Route entries for the lane; contract.mts spreads them into the route table. */
export const RA1_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "autoReview.set": { mode: "go" },
  "preferences.adoptTimezone": { mode: "go" },
  "notifications.declineIncomingCall": { mode: "go" },
  "paymentWallet.status": { mode: "go", readOnly: true },
  "paymentWallet.disconnect": { mode: "go" },
};

/** The procedures whose rows laneRA1State adds to the compared database state. */
export const RA1_PROCEDURES = new Set(Object.keys(RA1_ROUTES));

/** The rows the lane's cases may not change, compared in addition to the common state. */
export async function laneRA1State(system: System, seeded: Seeded) {
  const users = (await system.$queryRaw`SELECT id, timezone, locale, "botAvatarSet", "updatedAt"
    FROM "user" WHERE id = ANY(${[seeded.userId, `${seeded.userId}-other`]}::text[]) ORDER BY id`) as any[];
  const userPreferences = await system.userActionAutoReviewPreference.findMany({
    where: { userId: seeded.userId },
    select: { userId: true, enabled: true, skipApprovals: true },
  });
  const spacePreferences = await system.actionAutoReviewPreference.findMany({
    where: { spaceId: { in: seeded.spaces }, userId: seeded.userId },
    select: { spaceId: true, userId: true, enabled: true, skipApprovals: true },
    orderBy: { spaceId: "asc" },
  });
  const wallets = await system.paymentWallet.findMany({
    where: { userId: seeded.userId },
    select: { userId: true, provider: true, status: true, ciphertext: true, connectedAt: true },
  });
  return {
    laneRA1Users: users,
    laneRA1UserPreferences: userPreferences,
    laneRA1SpacePreferences: spacePreferences,
    laneRA1Wallets: wallets,
  };
}

// The answer's fields in the schema's key order.
const SETTINGS_FIELDS = ["mode", "enabled", "checkerAvailable", "skipApprovals"];

export function laneRA1Cases(system: System): Case[] {
  const cases: Case[] = [];

  /** The member's approval preference in their account's copy. */
  const accountPreference =
    (enabled: boolean, skipApprovals: boolean): Case["seed"] =>
    async (seeded) => {
      await system.userActionAutoReviewPreference.create({
        data: { userId: seeded.userId, enabled, skipApprovals },
      });
    };
  /** The Space's own copy: the Space override plus the preference row it applies. */
  const spacePreference =
    (enabled: boolean, skipApprovals: boolean, index = 0): Case["seed"] =>
    async (seeded) => {
      await system.spaceSettingOverride.create({
        data: { spaceId: seeded.spaces[index]!, userId: seeded.userId, setting: "confirmations" },
      });
      await system.actionAutoReviewPreference.create({
        data: {
          id: `${seeded.userId}-ap${index}`,
          spaceId: seeded.spaces[index]!,
          userId: seeded.userId,
          enabled,
          skipApprovals,
        },
      });
    };
  /** The Space's override without the preference row it applies: the first save inserts it. */
  const spaceOverrideOnly =
    (index = 0): Case["seed"] =>
    async (seeded) => {
      await system.spaceSettingOverride.create({
        data: { spaceId: seeded.spaces[index]!, userId: seeded.userId, setting: "confirmations" },
      });
    };
  const timezone =
    (value: string | null): Case["seed"] =>
    async (seeded) => {
      await system.user.update({ where: { id: seeded.userId }, data: { timezone: value } });
    };
  const wallet =
    (provider: string, status: string, fields: Record<string, unknown> = {}): Case["seed"] =>
    async (seeded) => {
      await system.paymentWallet.create({
        data: {
          id: `${seeded.userId}-wallet`,
          userId: seeded.userId,
          provider,
          status,
          ciphertext: `${seeded.userId}-sealed`,
          ...fields,
        },
      });
    };
  /** A one-to-one thread of the member's with one bot, and one bot message in it. */
  const botMessage =
    (clientNonce: string | null, blocks: unknown = [{ kind: "call_request", callId: "c", reason: "r", opening: "o", status: "ringing", expiresAt: "2999-01-01T00:00:00.000Z" }]): Case["seed"] =>
    async (seeded) => {
      const threadId = `${seeded.userId}-rath`;
      const botId = `${seeded.userId}-rabot`;
      await system.bot.create({
        data: {
          id: botId,
          spaceId: seeded.spaces[0]!,
          userId: seeded.userId,
          name: "Caller",
          color: "blue",
          modelProvider: "openrouter",
          modelId: "m",
        },
      });
      await system.thread.create({
        data: { id: threadId, spaceId: seeded.spaces[0]!, userId: seeded.userId, botId, nextMessageSeq: 10, nextEventSeq: 10 },
      });
      await system.message.create({
        data: {
          id: `${threadId}-m1`,
          threadId,
          seq: 1,
          role: "bot",
          botId,
          blocks,
          clientNonce,
          createdAt: new Date(Date.UTC(2020, 0, 1)),
        },
      });
    };

  // The fields a settings answer must carry; checkerAvailable depends on the deployment.
  const settings = (expect: { mode: string; enabled: boolean; skipApprovals: boolean }) =>
    async ({ result }: { result: { body: any } }) => {
      const answer = result.body?.json ?? result.body;
      if (!answer || SETTINGS_FIELDS.some((field) => !(field in answer)))
        throw new Error(`settings answer = ${JSON.stringify(answer)}`);
      if (
        answer.mode !== expect.mode ||
        answer.enabled !== expect.enabled ||
        answer.skipApprovals !== expect.skipApprovals
      )
        throw new Error(`settings = ${JSON.stringify(answer)}, want ${JSON.stringify(expect)}`);
    };

  const CALL_ID = "3f1b8a5e-6c2d-4e7f-8a9b-0c1d2e3f4a5b";

  // --------------------------------------------- autoReview.set ---------------------------------------------
  const set = (name: string, input: unknown, expect: { mode: string; enabled: boolean; skipApprovals: boolean }, extra: Partial<Case> = {}): Case => ({
    name: `ra1-autoreview-set-${name}`,
    procedure: "autoReview.set",
    input,
    check: settings(expect),
    ...extra,
  });
  cases.push(
    set("defaults", {}, { mode: "auto", enabled: true, skipApprovals: false }),
    set("never", { mode: "never" }, { mode: "never", enabled: false, skipApprovals: true }),
    set("ask", { mode: "ask" }, { mode: "ask", enabled: false, skipApprovals: false }),
    set("flags", { enabled: false, skipApprovals: true }, { mode: "never", enabled: false, skipApprovals: true }),
    set("mode-wins-over-flags", { mode: "auto", enabled: false, skipApprovals: true }, { mode: "auto", enabled: true, skipApprovals: false }),
    set("account-scope", { mode: "never", scope: "account" }, { mode: "never", enabled: false, skipApprovals: true }),
    set(
      "space-copy-updated",
      { mode: "auto" },
      { mode: "auto", enabled: true, skipApprovals: false },
      { seed: spacePreference(false, true) },
    ),
    // The Space copy's first save inserts the row: its defaults and its column order are the
    // insert's, not an update's.
    set(
      "space-copy-first-save-never",
      { mode: "never" },
      { mode: "never", enabled: false, skipApprovals: true },
      { seed: spaceOverrideOnly() },
    ),
    set(
      "space-copy-first-save-enabled-only",
      { enabled: false },
      { mode: "ask", enabled: false, skipApprovals: false },
      { seed: spaceOverrideOnly() },
    ),
    set(
      "space-copy-first-save-skip-only",
      { skipApprovals: true },
      { mode: "never", enabled: true, skipApprovals: true },
      { seed: spaceOverrideOnly() },
    ),
    set(
      "account-updated-over-space-copy",
      { mode: "auto", scope: "account" },
      { mode: "auto", enabled: true, skipApprovals: false },
      { seed: spacePreference(false, true) },
    ),
    set(
      "existing-account-preference",
      { skipApprovals: false },
      { mode: "auto", enabled: true, skipApprovals: false },
      { seed: accountPreference(true, true) },
    ),
    // Invalid input: the router refuses it before the procedure, on both sides.
    { name: "ra1-autoreview-set-bad-mode", procedure: "autoReview.set", input: { mode: "sometimes" } },
    { name: "ra1-autoreview-set-bad-enabled", procedure: "autoReview.set", input: { enabled: "true" } },
    { name: "ra1-autoreview-set-bad-scope", procedure: "autoReview.set", input: { scope: "everything" } },
  );

  // --------------------------------------- preferences.adoptTimezone ---------------------------------------
  const adopt = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `ra1-adopt-timezone-${name}`,
    procedure: "preferences.adoptTimezone",
    input,
    ...extra,
  });
  cases.push(
    adopt("none-saved", { timezone: "Asia/Tokyo" }),
    adopt("already-saved", { timezone: "Asia/Tokyo" }, { seed: timezone("Europe/Berlin") }),
    adopt("unknown-zone", { timezone: "No/Such_Zone" }),
    adopt("fixed-offset", { timezone: "+01:00" }),
    adopt("empty", { timezone: "" }),
    // Names the tz zip holds (or Unicode folding would match) that Intl refuses.
    adopt("factory", { timezone: "Factory" }),
    adopt("turkish-capital-i", { timezone: "EUROPE/\u0130STANBUL" }),
    adopt("kelvin-sign", { timezone: "Asia/\u212Aolkata" }),
    adopt("ascii-upper", { timezone: "EUROPE/ISTANBUL" }),
  );

  // ---------------------------------- notifications.declineIncomingCall ----------------------------------
  const declineCall = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `ra1-decline-call-${name}`,
    procedure: "notifications.declineIncomingCall",
    input,
    ...extra,
  });
  cases.push(
    declineCall("no-request", { callId: CALL_ID }),
    declineCall("bad-id", { callId: "not-a-uuid" }),
    // The request is in the member's own thread: settling it writes the block and pushes, so Go
    // hands the call over and TypeScript settles it.
    declineCall("ringing", { callId: CALL_ID }, { seed: botMessage(`call:${CALL_ID}:request`), declines: true }),
    declineCall("other-owners-request", { callId: CALL_ID }, { seed: botMessage("call:someone-else:request") }),
  );

  // ------------------------------------------ paymentWallet.status ------------------------------------------
  cases.push(
    {
      name: "ra1-wallet-status-none",
      procedure: "paymentWallet.status",
      input: undefined,
    },
    {
      name: "ra1-wallet-status-no-provider-ignores-row",
      procedure: "paymentWallet.status",
      input: undefined,
      seed: wallet("emulator", "connected", { connectedAt: new Date(Date.UTC(2020, 0, 2)) }),
    },
  );

  // ---------------------------------------- paymentWallet.disconnect ----------------------------------------
  cases.push(
    { name: "ra1-wallet-disconnect-none", procedure: "paymentWallet.disconnect", input: undefined },
    {
      name: "ra1-wallet-disconnect-drops-row",
      procedure: "paymentWallet.disconnect",
      input: undefined,
      seed: wallet("emulator", "connecting", {
        verificationUrl: "https://wallet.example/verify",
        expiresAt: new Date(Date.UTC(2020, 0, 2)),
      }),
      secretAnnouncements: true,
    },
  );

  return cases;
}
