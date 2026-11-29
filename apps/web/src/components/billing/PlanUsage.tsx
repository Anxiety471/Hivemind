import { useLingui } from "@lingui/react/macro";
import type { PlanBalance, PlanLimits, PlanLimitWindow } from "@rakazo/contracts";
import { modelCreditsUsd, planUsagePercent } from "@rakazo/contracts";
import { formatTimeUntil } from "@rakazo/core";
import { Progress } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../lib/query/query";
import { useBilling } from "./SubscriptionGate";

/** Shared by the account menu and Settings > Usage; the server caches provider reads. */
export function usePlanUsage() {
  const queries = useSpaceQueries();
  const { status } = useBilling();
  const { data } = useQuery({ ...queries.usage.limits.queryOptions(), staleTime: 60_000 });
  const plans = data ?? [];
  return { plans, creditsUsd: modelCreditsUsd(status) };
}

function useFormatMoney() {
  const { i18n } = useLingui();
  return (amount: number, currency: string) =>
    new Intl.NumberFormat(i18n.locale, { style: "currency", currency }).format(amount);
}

/** What the account menu shows beside Usage, or null when there is nothing to watch. */
export function useUsageHint(): string | null {
  const { t } = useLingui();
  const { plans, creditsUsd } = usePlanUsage();
  const money = useFormatMoney();
  const used = planUsagePercent(plans);
  if (used !== null) return t`${Math.round(used)}% used`;
  if (creditsUsd !== null) return t`${money(creditsUsd, "USD")} left`;
  const balance = plans.flatMap((plan) => plan.balances ?? [])[0];
  if (balance) return t`${money(balance.amount, balance.currency)} left`;
  return null;
}

function WindowUsage({ window }: { window: PlanLimitWindow }) {
  const { t, i18n } = useLingui();
  const label = { session: t`Session`, week: t`Weekly`, month: t`Monthly` }[window.period];
  const used = Math.round(window.usedPercent);
  const reset = formatTimeUntil(window.resetsAt, i18n.locale);
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-body-sm">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="tabular-nums text-foreground">{used}%</span>
      </div>
      <Progress
        value={used}
        aria-label={label}
        className="mt-1.5 h-1.5 [&_[data-slot=progress-indicator]]:bg-link"
      />
      {reset ? (
        <p className="mt-1.5 truncate text-label text-muted-foreground">{t`Resets in ${reset}`}</p>
      ) : null}
    </div>
  );
}

function BalanceUsage({ balance }: { balance: PlanBalance }) {
  const { t } = useLingui();
  const money = useFormatMoney();
  return (
    <div className="flex items-baseline justify-between gap-2 text-body-sm">
      <span className="text-muted-foreground">{t`Balance`}</span>
      <span className="tabular-nums text-foreground">
        {money(balance.amount, balance.currency)}
      </span>
    </div>
  );
}

/** One connection: its name, its account label when that tells accounts apart, and its limits. */
function PlanCard({ plan }: { plan: PlanLimits }) {
  return (
    <section data-testid="plan-limits" className="min-w-0 rounded-xl border border-border p-4">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-body font-medium text-foreground">{plan.name}</span>
        {plan.label !== plan.name ? (
          <span className="min-w-0 truncate text-body-sm text-muted-foreground">{plan.label}</span>
        ) : null}
      </div>
      {plan.windows.length || plan.balances?.length ? (
        <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
          {plan.windows.map((window) => (
            <WindowUsage key={window.period} window={window} />
          ))}
          {plan.balances?.map((balance) => (
            <BalanceUsage key={balance.currency} balance={balance} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** Each connection's allowances and balances and the credit balance; the caller frames them. */
export function PlanUsageRows() {
  const { t } = useLingui();
  const { plans, creditsUsd } = usePlanUsage();
  const money = useFormatMoney();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {plans.map((plan) => (
        <PlanCard key={plan.credentialId} plan={plan} />
      ))}
      {creditsUsd !== null ? (
        <div
          data-testid="credit-balance"
          className="flex items-baseline justify-between gap-3 rounded-xl border border-border p-4"
        >
          <span className="text-body font-medium text-foreground">{t`Credits`}</span>
          <span className="text-body tabular-nums text-foreground">
            {t`${money(creditsUsd, "USD")} left`}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Settings > Usage; renders nothing for a member with no connection to watch or credits. */
export function PlanUsage() {
  const { plans, creditsUsd } = usePlanUsage();
  if (!plans.length && creditsUsd === null) return null;
  return (
    <div className="mb-3">
      <PlanUsageRows />
    </div>
  );
}
