import { Trans, useLingui } from "@lingui/react/macro";
import type { UsageBreakdownBot, UsageBreakdownModel, UsageDateRange } from "@rakazo/contracts";
import {
  OptionSelect,
  SectionHeading,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@rakazo/ui-web";
import { Button } from "@rakazo/ui-web/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web/components/ui/table";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ReactNode, RefObject } from "react";
import { useEffect, useState } from "react";
import { useSpaceQueries } from "../../lib/query/query";

/** Models shown before "Show all"; the table is sorted so the costliest come first. */
const MODEL_PREVIEW_COUNT = 8;

type Metric = "cost" | "tokens";

function formatters(locale: string) {
  const count = new Intl.NumberFormat(locale);
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  return {
    count: (value: number | null | undefined) => (value == null ? "—" : count.format(value)),
    compact: (value: number | null | undefined) => (value == null ? "—" : compact.format(value)),
    usd: (value: number | null | undefined) =>
      value == null ? "—" : value > 0 && value < 0.01 ? `<${usd.format(0.01)}` : usd.format(value),
    percent: (value: number | null) => (value == null ? "—" : percent.format(value)),
  };
}

/** Cache reads over input tokens (input already includes the cached part); null when unknown. */
function cacheHitRate(
  cacheReadTokens: number | null | undefined,
  inputTokens: number | null | undefined,
): number | null {
  if (cacheReadTokens == null || inputTokens == null || inputTokens <= 0) return null;
  return cacheReadTokens / inputTokens;
}

function useFormat() {
  const { i18n } = useLingui();
  return formatters(i18n.locale);
}

/** A figure with a tooltip; the trigger is focusable so the detail reaches keyboard users too. */
function Hint({ tip, children }: { tip: ReactNode; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger className="cursor-default rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
        {children}
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

/** Marks a figure that leaves some calls out; the tooltip says how many. */
function PartialMark({ tip }: { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={tip}
        className="ml-0.5 cursor-default rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        +
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

function CacheHitCell({ row }: { row: UsageBreakdownModel }) {
  const { t } = useLingui();
  const f = useFormat();
  if (row.cacheReadTokens == null) return <>—</>;
  const rate = cacheHitRate(row.cacheReadTokens, row.inputTokens);
  return (
    <Hint
      tip={
        <span className="flex flex-col">
          <span className="tabular-nums">{t`Read ${f.count(row.cacheReadTokens)}`}</span>
          <span className="tabular-nums">{t`Written ${f.count(row.cacheWriteTokens)}`}</span>
        </span>
      }
    >
      {f.percent(rate)}
    </Hint>
  );
}

/** Model rows by what they cost, then by tokens and calls; unpriced rows fall after priced ones. */
function byImportance(a: UsageBreakdownModel, b: UsageBreakdownModel) {
  return (
    (b.costUsd ?? -1) - (a.costUsd ?? -1) ||
    (b.totalTokens ?? -1) - (a.totalTokens ?? -1) ||
    b.modelCalls - a.modelCalls
  );
}

export function UsageSettingsPanel({ panelRef }: { panelRef?: RefObject<HTMLDivElement | null> }) {
  const { t, i18n } = useLingui();
  const f = useFormat();
  const queries = useSpaceQueries();
  const [range, setRange] = useState<UsageDateRange>("30d");
  const [selectedBot, setSelectedBot] = useState<UsageBreakdownBot | null>(null);
  const [selectedModel, setSelectedModel] = useState<{ key: string; label: string } | null>(null);
  const [chartMetric, setChartMetric] = useState<Metric | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const botId = selectedBot?.id ?? "all";
  const modelKey = selectedModel?.key ?? "all";

  const input = {
    range,
    ...(botId !== "all" ? { botId } : {}),
    ...(modelKey !== "all"
      ? (([provider, model]) => ({ provider, model }))(JSON.parse(modelKey) as [string, string])
      : {}),
  };

  const { data, isError, isPlaceholderData } = useQuery({
    ...queries.usage.breakdown.queryOptions({ input }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const ranges: { id: UsageDateRange; label: string }[] = [
    { id: "today", label: t`Today` },
    { id: "7d", label: t`7 days` },
    { id: "30d", label: t`30 days` },
    { id: "all", label: t`All time` },
  ];

  // The lists keep the previous result while the next one loads; the numbers never do, nor after a failed read.
  const fresh = isPlaceholderData || isError ? undefined : data;
  const bots = data?.bots ?? (selectedBot ? [selectedBot] : []);
  const models = [...(fresh?.models ?? [])].sort(byImportance);
  const shownModels = showAllModels ? models : models.slice(0, MODEL_PREVIEW_COUNT);
  const overTime = fresh?.overTime ?? [];
  const monthly = fresh?.overTimeUnit === "month";
  const totals = fresh?.totals;
  const hasCost = overTime.some((p) => p.costUsd != null) || totals?.costUsd != null;
  const metric: Metric = chartMetric ?? (hasCost ? "cost" : "tokens");
  const modelNames = data?.modelOptions ?? [];
  const modelOptions = data
    ? modelNames.map((m) => ({
        key: JSON.stringify([m.provider, m.model]),
        label:
          modelNames.filter((other) => other.model === m.model).length > 1
            ? `${m.model} (${m.provider})`
            : m.model,
      }))
    : selectedModel
      ? [selectedModel]
      : [];

  // A new date range can drop the selected bot or model from the lists: go back to all.
  useEffect(() => {
    if (!data || isPlaceholderData) return;
    if (botId !== "all" && !data.bots.some((b) => b.id === botId)) setSelectedBot(null);
    if (modelKey !== "all" && !modelOptions.some((m) => m.key === modelKey)) setSelectedModel(null);
  }, [data, isPlaceholderData, botId, modelKey, modelOptions]);

  const chartValue = (point: { totalTokens: number | null; costUsd: number | null }) =>
    metric === "cost" ? point.costUsd : point.totalTokens;
  const chartMax = Math.max(0, ...overTime.map((p) => chartValue(p) ?? 0));
  const chartScale = (value: number) => (chartMax > 0 ? value / chartMax : 0);
  const labelIndexes = new Set(
    overTime.length <= 2
      ? overTime.map((_, index) => index)
      : [0, Math.floor((overTime.length - 1) / 2), overTime.length - 1],
  );
  const formatDay = (date: string) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(
      i18n.locale,
      monthly
        ? { month: "short", year: "numeric", timeZone: "UTC" }
        : { month: "short", day: "numeric", timeZone: "UTC" },
    );

  const stats = [
    { label: t`Runs`, value: f.count(totals?.runs) },
    {
      label: t`Tokens`,
      value: f.compact(totals?.totalTokens),
      exact: totals?.totalTokens != null ? f.count(totals.totalTokens) : null,
      partial:
        totals && totals.totalTokens != null && totals.untrackedCalls > 0
          ? t`Calls without token counts: ${f.count(totals.untrackedCalls)}`
          : null,
    },
    {
      label: t`Cost`,
      value: f.usd(totals?.costUsd),
      partial:
        totals && totals.costUsd != null && totals.unpricedCalls > 0
          ? t`Calls without a price: ${f.count(totals.unpricedCalls)}`
          : null,
    },
    {
      label: t`Cache hits`,
      value: f.percent(cacheHitRate(totals?.cacheReadTokens, totals?.inputTokens)),
      exact:
        totals?.cacheReadTokens != null &&
        cacheHitRate(totals.cacheReadTokens, totals.inputTokens) != null ? (
          <span className="flex flex-col">
            <span className="tabular-nums">{t`Read ${f.count(totals.cacheReadTokens)}`}</span>
            <span className="tabular-nums">{t`Written ${f.count(totals.cacheWriteTokens)}`}</span>
            <span className="tabular-nums">{t`Input ${f.count(totals.inputTokens)}`}</span>
          </span>
        ) : null,
      partial: null,
    },
  ];

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-testid="usage-settings"
      className="space-y-6 outline-none"
    >
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          aria-label={t`Date range`}
          value={[range]}
          onValueChange={([next]) => {
            if (next) setRange(next as UsageDateRange);
          }}
          spacing={1}
          className="grid w-fit grid-cols-4 rounded-lg bg-muted p-1"
        >
          {ranges.map((r) => (
            <ToggleGroupItem
              key={r.id}
              value={r.id}
              className="text-body-sm aria-pressed:bg-background aria-pressed:shadow-sm"
            >
              {r.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <OptionSelect
          value={botId}
          onValueChange={(id) => setSelectedBot(bots.find((bot) => bot.id === id) ?? null)}
          aria-label={t`Bot`}
          className="min-w-32 flex-1"
          options={[
            { value: "all", label: t`All bots` },
            ...bots.map((bot) => ({
              value: bot.id,
              label:
                bot.name == null
                  ? t`Deleted bot`
                  : bot.deleted
                    ? t`${bot.name} (deleted)`
                    : bot.name,
            })),
          ]}
        />
        <OptionSelect
          value={modelKey}
          onValueChange={(key) =>
            setSelectedModel(modelOptions.find((model) => model.key === key) ?? null)
          }
          aria-label={t`Model`}
          className="min-w-32 flex-1"
          options={[
            { value: "all", label: t`All models` },
            ...modelOptions.map((m) => ({ value: m.key, label: m.label })),
          ]}
        />
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-xl border border-border px-4 py-3">
            <dt className="text-body-sm text-muted-foreground">{stat.label}</dt>
            <dd className="mt-1 flex items-baseline text-heading3 font-medium tabular-nums text-foreground">
              {stat.exact ? <Hint tip={stat.exact}>{stat.value}</Hint> : stat.value}
              {stat.partial ? <PartialMark tip={stat.partial} /> : null}
            </dd>
          </div>
        ))}
      </dl>

      {overTime.length > 0 ? (
        <div className="rounded-xl border border-border px-4 py-3">
          <div className="mb-3 flex items-center justify-between gap-3">
            <SectionHeading variant="label">
              <Trans>Usage over time</Trans>
            </SectionHeading>
            {hasCost ? (
              <ToggleGroup
                aria-label={t`Chart metric`}
                value={[metric]}
                onValueChange={([next]) => {
                  if (next) setChartMetric(next as Metric);
                }}
                spacing={1}
                className="grid w-fit grid-cols-2 rounded-lg bg-muted p-0.5"
              >
                <ToggleGroupItem
                  value="cost"
                  className="text-label aria-pressed:bg-background aria-pressed:shadow-sm"
                >
                  <Trans>Cost</Trans>
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="tokens"
                  className="text-label aria-pressed:bg-background aria-pressed:shadow-sm"
                >
                  <Trans>Tokens</Trans>
                </ToggleGroupItem>
              </ToggleGroup>
            ) : null}
          </div>
          <div className="flex gap-2">
            <div className="flex h-32 w-12 shrink-0 flex-col justify-between text-right text-caption tabular-nums text-muted-foreground">
              <span>{metric === "cost" ? f.usd(chartMax) : f.compact(chartMax)}</span>
              <span>0</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex h-32 items-end gap-1 border-b border-border">
                {overTime.map((point) => {
                  const value = chartValue(point);
                  const day = formatDay(point.date);
                  const hit = cacheHitRate(point.cacheReadTokens, point.inputTokens);
                  const tokensText = f.count(point.totalTokens);
                  const costText = f.usd(point.costUsd);
                  const label = t`${day}: ${tokensText} tokens, ${costText}`;
                  return (
                    <Tooltip key={point.date}>
                      <TooltipTrigger
                        aria-label={label}
                        className="flex h-full min-w-0 flex-1 items-end rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span
                          className="w-full rounded-t-sm bg-foreground/70"
                          style={{
                            height: value ? `${Math.max(2, chartScale(value) * 100)}%` : "0%",
                          }}
                        />
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="flex flex-col gap-0.5">
                          <span className="font-medium">{day}</span>
                          <span className="tabular-nums">{t`${tokensText} tokens`}</span>
                          <span className="tabular-nums">
                            {costText}
                            {point.costUsd != null && point.unpricedCalls > 0 ? "+" : ""}
                          </span>
                          {hit != null ? (
                            <span className="tabular-nums">{t`${f.percent(hit)} cache hits`}</span>
                          ) : null}
                          <span className="tabular-nums">{t`${f.count(point.modelCalls)} calls`}</span>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
              <div className="relative mt-1 h-4 text-caption whitespace-nowrap text-muted-foreground">
                {overTime.map((point, index) =>
                  labelIndexes.has(index) ? (
                    <span
                      key={point.date}
                      className="absolute top-0 -translate-x-1/2 tabular-nums first:translate-x-0 last:-translate-x-full"
                      style={{ left: `${((index + 0.5) / overTime.length) * 100}%` }}
                    >
                      {formatDay(point.date)}
                    </span>
                  ) : null,
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {models.length > 0 ? (
        <div className="rounded-xl border border-border px-2">
          <Table className="text-body">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground">
                  <Trans>Model</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Calls</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Input</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Cached</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Output</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Cost</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shownModels.map((row) => {
                const share =
                  row.costUsd != null && totals?.costUsd
                    ? Math.min(1, row.costUsd / totals.costUsd)
                    : null;
                return (
                  <TableRow key={`${row.provider}:${row.model}`} className="hover:bg-transparent">
                    <TableCell>
                      <div className="text-foreground">{row.model}</div>
                      <div className="text-label text-muted-foreground">{row.provider}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {f.count(row.modelCalls)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {f.count(row.inputTokens)}
                      {row.inputTokens != null && row.untrackedCalls > 0 ? (
                        <PartialMark
                          tip={t`Calls without token counts: ${f.count(row.untrackedCalls)}`}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <CacheHitCell row={row} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {f.count(row.outputTokens)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div className="flex items-center justify-end gap-2">
                        {share != null ? (
                          <span
                            aria-hidden
                            className="h-1.5 w-12 overflow-hidden rounded-full bg-muted"
                          >
                            <span
                              className="block h-full rounded-full bg-foreground/70"
                              style={{ width: `${share * 100}%` }}
                            />
                          </span>
                        ) : null}
                        <span>
                          {f.usd(row.costUsd)}
                          {row.unpricedCalls > 0 && row.costUsd != null ? (
                            <PartialMark
                              tip={t`Calls without a price: ${f.count(row.unpricedCalls)}`}
                            />
                          ) : null}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {models.length > MODEL_PREVIEW_COUNT ? (
            <div className="flex justify-center pb-2 pt-1">
              <Button variant="ghost" size="sm" onClick={() => setShowAllModels((on) => !on)}>
                {showAllModels ? <Trans>Show fewer</Trans> : t`Show all ${models.length}`}
              </Button>
            </div>
          ) : null}
        </div>
      ) : isError ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>Could not load usage.</Trans>
        </p>
      ) : !fresh ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>Loading usage…</Trans>
        </p>
      ) : (
        <p className="text-body-sm text-muted-foreground">
          <Trans>No usage for this selection.</Trans>
        </p>
      )}
    </div>
  );
}
