import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { loadRunCostMap } from "./thread-snapshot.js";

// A run's badge sums the model-priced cost of its calls, not what the provider reported.
describe("run cost badges", () => {
  it("sums modelCostUsd per run and ignores the provider's reported cost", async () => {
    const groupBy = vi.fn(async () => [
      { runId: "run-a", _sum: { modelCostUsd: 0.25 } },
      { runId: "run-b", _sum: { modelCostUsd: null } },
    ]);
    const tx = { usageRecord: { groupBy } } as unknown as {
      usageRecord?: PrismaClient["usageRecord"];
    };
    const costs = await loadRunCostMap(tx, ["run-a", "run-b", "run-a"]);
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({ _sum: { modelCostUsd: true } }));
    expect(costs.get("run-a")).toBe(0.25);
    expect(costs.has("run-b")).toBe(false);
  });
});
