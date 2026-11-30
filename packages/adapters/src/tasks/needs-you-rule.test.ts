import { describe, expect, it } from "vitest";
import { isNeedsYouCandidate, needsYouVerdict } from "./needs-you-rule.js";

const clear = {
  credential: 0.05,
  payment: 0.02,
  irreversible: 0.1,
  preference: 0.2,
  physical: 0.01,
};

describe("needs-you verdict", () => {
  it("hands a ticket to the bots when a bot can likely do it and no blocker is likely", () => {
    expect(needsYouVerdict({ bot_can_do: 0.85, ...clear }, true)).toEqual({
      verdict: "bot_can_proceed",
      category: "bot_can_do",
    });
  });

  it("keeps a ticket with the person when any blocker is more than unlikely", () => {
    expect(needsYouVerdict({ bot_can_do: 0.9, ...clear, payment: 0.35 }, true)).toEqual({
      verdict: "needs_person",
      category: "unsure",
    });
  });

  it("labels a kept ticket with its most likely blocker, the first on a tie", () => {
    expect(
      needsYouVerdict({ bot_can_do: 0.2, ...clear, payment: 0.8, physical: 0.8 }, true),
    ).toEqual({ verdict: "needs_person", category: "payment" });
  });

  it("keeps a ticket with the person when a bot is not likely able to do it", () => {
    expect(needsYouVerdict({ bot_can_do: 0.6, ...clear }, true).verdict).toBe("needs_person");
  });

  it("does not hand a ticket to the bots on uncalibrated or missing answers", () => {
    expect(needsYouVerdict({ bot_can_do: 1, ...clear }, false).verdict).toBe("needs_person");
    const { physical: _missing, ...partial } = clear;
    expect(needsYouVerdict({ bot_can_do: 0.95, ...partial }, true).verdict).toBe("needs_person");
  });
});

describe("needs-you candidate", () => {
  const open = { title: "Plain title", description: null, pendingDecision: false };
  it("is a blocked or review ticket that waits on a decision or mentions the user", () => {
    expect(isNeedsYouCandidate({ ...open, status: "blocked", pendingDecision: true })).toBe(true);
    expect(
      isNeedsYouCandidate({ ...open, status: "review", description: "Waiting on @user to choose" }),
    ).toBe(true);
  });

  it("leaves out tickets outside blocked and review, and tickets without a waiting person", () => {
    expect(isNeedsYouCandidate({ ...open, status: "doing", pendingDecision: true })).toBe(false);
    expect(isNeedsYouCandidate({ ...open, status: "blocked" })).toBe(false);
  });
});
