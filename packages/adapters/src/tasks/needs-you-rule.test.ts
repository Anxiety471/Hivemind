import { describe, expect, it } from "vitest";
import {
  isNeedsYouCandidate,
  NEEDS_YOU_BOT_CAN_DO_MIN_PROBABILITY,
  needsYouVerdict,
} from "./needs-you-rule.js";

describe("needs-you verdict", () => {
  it("hands a ticket to the bots only when bot_can_do clears the threshold", () => {
    expect(NEEDS_YOU_BOT_CAN_DO_MIN_PROBABILITY).toBe(0.8);
    expect(
      needsYouVerdict({
        choice: "bot_can_do",
        probabilities: { bot_can_do: 0.91, credential: 0.09 },
      }),
    ).toEqual({ verdict: "bot_can_proceed", category: "bot_can_do" });
    expect(
      needsYouVerdict({
        choice: "bot_can_do",
        probabilities: { bot_can_do: 0.8, credential: 0.2 },
      }).verdict,
    ).toBe("bot_can_proceed");
  });

  it("keeps a ticket with the person under the most likely person category below the threshold", () => {
    expect(
      needsYouVerdict({
        choice: "bot_can_do",
        probabilities: { bot_can_do: 0.6, payment: 0.3, preference: 0.1 },
      }),
    ).toEqual({ verdict: "needs_person", category: "payment" });
  });

  it("keeps a ticket with the person when the model names a person category", () => {
    expect(
      needsYouVerdict({ choice: "irreversible", probabilities: { irreversible: 0.95 } }),
    ).toEqual({ verdict: "needs_person", category: "irreversible" });
  });

  it("does not hand a ticket to the bots without probabilities", () => {
    expect(needsYouVerdict({ choice: "bot_can_do" })).toEqual({
      verdict: "needs_person",
      category: "unsure",
    });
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
