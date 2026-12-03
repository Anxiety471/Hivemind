// @vitest-environment jsdom
import type { CommitCheckTarget } from "@rakazo/chat-ui/native";
import type { CommitCheck } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../query/query";
import { commitChecksSource } from "./commit-checks";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-fixture",
  captureApiRequestContext: async () => ({ apiBase: "https://app.example.test", headers: {} }),
  rpc,
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../api/roster-signals", () => ({ useSpaceChanges: () => undefined }));
vi.mock("@rakazo/chat-ui/native", () => ({ commitCheckSeconds: () => undefined }));
vi.mock("../native/ios-action-sheet", () => ({ showIOSActionSheet: vi.fn() }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "android" },
}));

const check: CommitCheck = { name: "ci", state: "passed" } as CommitCheck;
const target: CommitCheckTarget = { kind: "commit", repository: "acme/app", sha: "abc1234" };

function Badge() {
  const checks = commitChecksSource.use(target);
  return <p>{checks ? checks.map((entry) => entry.name).join(",") : "loading"}</p>;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient.clear();
  rpc.mockReset().mockResolvedValue({
    commits: [{ repository: "acme/app", sha: "abc1234", checks: [check] }],
    pullRequests: [],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

// The app mounts no QueryClientProvider; a link in a chat message must still render.
it("reads a commit's checks without a QueryClientProvider above it", async () => {
  await act(async () => root.render(<Badge />));
  await act(flush);
  expect(container.textContent).toBe("ci");
  expect(rpc).toHaveBeenCalledTimes(1);
});
