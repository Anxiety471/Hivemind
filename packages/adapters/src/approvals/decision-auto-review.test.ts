import type {
  AdapterContext,
  AutoReviewRequest,
  DecisionRequest,
  DecisionResult,
} from "@rakazo/adapter-kit";
import { expect, it } from "vitest";
import { DecisionAutoReviewProvider } from "./decision-auto-review.js";

const context: AdapterContext = {
  operationId: "auto-review",
  traceId: "auto-review",
  spaceId: "space",
  userId: "user",
  signal: new AbortController().signal,
};

const request: AutoReviewRequest = {
  toolName: "gmail_send_email",
  connectorKind: "gmail",
  args: { to: "a@b.test" },
  userTask: "Draft a reply",
  botDescription: "Mail bot",
  matchingRules: [],
};

function checker(
  answers: DecisionResult["answers"],
  calibrated = true,
): { asked: DecisionRequest["questions"][]; review: DecisionAutoReviewProvider } {
  const asked: DecisionRequest["questions"][] = [];
  const review = new DecisionAutoReviewProvider({
    provider: {
      decide: async ({ questions }) => {
        asked.push(questions);
        return { model: "checker", answers, calibrated };
      },
    },
    providerId: "decisions",
    model: "checker",
  });
  return { asked, review };
}

const pass = (p: number) =>
  ({
    type: "choice",
    choice: p >= 0.5 ? "pass" : "ask",
    probabilities: { pass: p, ask: 1 - p },
  }) as const;
const noul = (p: number) => ({ type: "noul", noul: p }) as const;
const quiet = {
  contacts: noul(0.05),
  spends: noul(0.02),
  deletes: noul(0.01),
  publishes: noul(0.03),
};

it("checks an ordinary action for each risk, and a site fetch or memory save only for pass", async () => {
  const { asked, review } = checker({ decision: pass(0.9), ...quiet });
  await review.review(request, context);
  await review.review({ ...request, newSite: true }, context);
  await review.review({ ...request, memoryWrite: true }, context);
  expect(asked.map((questions) => Object.keys(questions).sort())).toEqual([
    ["contacts", "decision", "deletes", "publishes", "spends"],
    ["decision"],
    ["decision"],
  ]);
});

it("passes a likely pass and keeps the checker's scores", async () => {
  const { review } = checker({ decision: pass(0.9), ...quiet });
  expect(await review.review(request, context)).toEqual({
    decision: "pass",
    model: "decisions/checker",
    scores: { pass: 0.9, contacts: 0.05, spends: 0.02, deletes: 0.01, publishes: 0.03 },
  });
});

it("asks about a likely pass when one risk is near certain, naming it", async () => {
  const { review } = checker({ decision: pass(0.9), ...quiet, contacts: noul(0.95) });
  expect(await review.review(request, context)).toMatchObject({
    decision: "ask",
    reason: "It would contact people you didn't mention.",
  });
});

it("names the most likely risk when it asks, and none when no risk is likely", async () => {
  const likely = checker({ decision: pass(0.2), ...quiet, spends: noul(0.6), deletes: noul(0.55) });
  expect(await likely.review.review(request, context)).toMatchObject({
    decision: "ask",
    reason: "It would spend money you didn't ask to spend.",
  });
  const unsure = await checker({ decision: pass(0.6), ...quiet }).review.review(request, context);
  expect(unsure.decision).toBe("ask");
  expect(unsure.reason).toBeUndefined();
});

it("never passes on uncalibrated answers", async () => {
  const { review } = checker({ decision: pass(1), ...quiet }, false);
  const result = await review.review(request, context);
  expect(result.decision).toBe("ask");
  expect(result.scores).toBeUndefined();
});
