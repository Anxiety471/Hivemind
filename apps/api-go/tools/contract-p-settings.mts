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
import type { Case, Seeded } from "./contract.mts";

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
  ];
}
