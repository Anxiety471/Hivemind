// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { PlanLimits } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ plans: [] as unknown[] }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: state.plans }),
}));

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({ usage: { limits: { queryOptions: () => ({}) } } }),
}));

vi.mock("./SubscriptionGate", () => ({
  useBilling: () => ({ status: null }),
}));

import { PlanUsage, useUsageHint } from "./PlanUsage";

const plans: PlanLimits[] = [
  {
    credentialId: "c1",
    name: "OpenCode Go",
    label: "Work",
    windows: [{ period: "session", usedPercent: 40, resetsAt: null }],
  },
  {
    credentialId: "c2",
    name: "OpenCode Go",
    label: "Personal",
    windows: [
      { period: "session", usedPercent: 80, resetsAt: null },
      { period: "week", usedPercent: 12, resetsAt: null },
    ],
  },
  {
    credentialId: "c3",
    name: "DeepSeek",
    label: "DeepSeek",
    windows: [],
    balances: [{ amount: 4.5, currency: "USD" }],
  },
];

i18n.loadAndActivate({ locale: "en", messages: {} });

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement | undefined;

function render(node: ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<I18nProvider i18n={i18n}>{node}</I18nProvider>));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  state.plans = [];
});

function Hint() {
  return <span data-testid="hint">{useUsageHint() ?? "none"}</span>;
}

it("gives each connection its own card, with accounts told apart by label", () => {
  state.plans = plans;
  const el = render(<PlanUsage />);
  const cards = el.querySelectorAll("[data-testid=plan-limits]");
  expect(cards).toHaveLength(3);
  expect(cards[0]?.textContent).toContain("Work");
  expect(cards[1]?.textContent).toContain("Personal");
  expect(cards[1]?.querySelectorAll("[role=progressbar]")).toHaveLength(2);
});

it("shows a prepaid balance as an amount rather than a bar", () => {
  state.plans = [plans[2]];
  const el = render(<PlanUsage />);
  const card = el.querySelector("[data-testid=plan-limits]");
  expect(card?.querySelector("[role=progressbar]")).toBeNull();
  expect(card?.textContent).toContain("Balance");
  expect(card?.textContent).toContain("$4.50");
});

it("shows the fullest window across subscriptions, else the balance", () => {
  state.plans = plans;
  const el = render(<Hint />);
  expect(el.textContent).toBe("40% used");
  act(() =>
    root?.render(
      <I18nProvider i18n={i18n}>
        <Hint />
      </I18nProvider>,
    ),
  );
  state.plans = [plans[2]];
  act(() =>
    root?.render(
      <I18nProvider i18n={i18n}>
        <Hint />
      </I18nProvider>,
    ),
  );
  expect(container?.textContent).toBe("$4.50 left");
});
