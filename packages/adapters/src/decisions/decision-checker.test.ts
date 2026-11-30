import { beforeEach, describe, expect, it, vi } from "vitest";
import { decisionChecker } from "./decision-checker.js";

const saved = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  approval: null as null | { provider: string; modelId: string },
}));
vi.mock("../approvals/decision-key.js", () => ({
  savedDecisionApiKey: async (_deps: unknown, _scope: unknown, provider: string) =>
    saved.keys[provider],
}));
vi.mock("../models/model-roles.js", () => ({
  effectiveModelRole: async () => ({ primary: saved.approval }),
}));

describe("decisionChecker", () => {
  const deps = {} as Parameters<typeof decisionChecker>[0];
  const scope = { userId: "user-1", spaceId: "space-1" };
  beforeEach(() => {
    saved.keys = {};
    saved.approval = null;
  });

  it("uses the member's approval decision model when its provider has a saved key", async () => {
    saved.approval = { provider: "openrouter", modelId: "typesafe/jev-1.14" };
    saved.keys = { openrouter: "or-key", typesafe: "ts-key" };
    await expect(decisionChecker(deps, scope, {})).resolves.toEqual({
      provider: "openrouter",
      model: "typesafe/jev-1.14",
      apiKey: "or-key",
    });
  });

  it("falls back to the pinned Jev with a saved TypeSafe key, then the deployment's", async () => {
    saved.approval = { provider: "openai", modelId: "gpt-5" };
    saved.keys = { typesafe: "ts-key" };
    await expect(
      decisionChecker(deps, scope, { TYPESAFE_API_KEY: "deployment-key" }),
    ).resolves.toEqual({ provider: "typesafe", model: "jev-1.14.0", apiKey: "ts-key" });
    saved.keys = {};
    await expect(
      decisionChecker(deps, scope, { TYPESAFE_API_KEY: "deployment-key" }),
    ).resolves.toEqual({ provider: "typesafe", model: "jev-1.14.0", apiKey: "deployment-key" });
    await expect(decisionChecker(deps, scope, {})).resolves.toBeUndefined();
  });
});
