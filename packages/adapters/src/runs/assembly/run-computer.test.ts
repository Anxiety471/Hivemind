import type { ComputerRef } from "@rakazo/adapter-kit";
import { flush } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import { lazyRunComputer } from "./run-computer.js";

const computer = { id: "computer-1" } as unknown as ComputerRef;

describe("lazyRunComputer warm start", () => {
  it("shares a warm start with the first tool that needs the computer", async () => {
    const start = vi.fn(async () => computer);
    const lazy = lazyRunComputer(start);
    lazy.warm();
    await expect(lazy.get()).resolves.toBe(computer);
    expect(start).toHaveBeenCalledTimes(1);
    expect(lazy.ready).toBe(computer);
  });

  it("forgets a failed warm start, so a later use starts again and the run is not failed", async () => {
    const onFailure = vi.fn();
    const start = vi
      .fn<() => Promise<ComputerRef>>()
      .mockRejectedValueOnce(new Error("provider busy"))
      .mockResolvedValueOnce(computer);
    const lazy = lazyRunComputer(start, onFailure);
    lazy.warm();
    await flush();
    expect(() => lazy.throwIfFailed()).not.toThrow();
    expect(onFailure).not.toHaveBeenCalled();
    await expect(lazy.get()).resolves.toBe(computer);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
