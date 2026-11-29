import { Trans, useLingui } from "@lingui/react/macro";
import { runCategoryUses } from "@rakazo/chat-ui/tool-category";
import { cn, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@rakazo/ui-web";
import { Maximize2 } from "lucide-react";
import type { CheckpointGraph } from "../../../lib/chat/checkpoint-graph";
import { formatClockDuration, formatModelTitle } from "../../../lib/chat/checkpoint-graph";
import { OdometerCost } from "./OdometerCost";
import { StepCategoryIcon, useCategoryLabel } from "./step-icons";
import { categoryStates, useReceiptTools } from "./tool-receipt";

/** Categories the collapsed pill shows before it counts the rest. */
const MAX_CATEGORY_CHIPS = 5;

export interface CollapsedMonitorPillProps {
  graph: CheckpointGraph;
  title: string;
  modelId?: string | null;
  costUsd?: number | null;
  totalDurationMs?: number;
  status: "running" | "waiting" | "completed" | "stopped" | "failed";
  onExpand: () => void;
}

export function CollapsedMonitorPill({
  graph,
  title,
  modelId,
  costUsd,
  totalDurationMs,
  status,
  onExpand,
}: CollapsedMonitorPillProps) {
  const { t } = useLingui();
  const displayTitle = formatModelTitle(modelId, title);
  const receiptTools = useReceiptTools();
  const categoryLabel = useCategoryLabel();
  // One chip per category the run used, in order of first use, so repeats read as a count.
  const uses = runCategoryUses(
    graph.nodes.map((node) => node.step),
    receiptTools,
  );
  const chipUses = uses.slice(0, MAX_CATEGORY_CHIPS);
  const overflowCount = uses.length - chipUses.length;
  const states = categoryStates(graph.nodes, receiptTools);
  const clockLabel = formatClockDuration(
    totalDurationMs && totalDurationMs > 0 ? totalDurationMs : graph.totalDurationMs,
  );

  return (
    <TooltipProvider>
      <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-card px-2.5 py-1 shadow-2xs transition-colors hover:border-border/90 hover:bg-accent/35">
        <button
          type="button"
          data-testid="activity-trigger"
          onClick={onExpand}
          aria-expanded={false}
          aria-label={t`Expand agent monitor for ${displayTitle}`}
          className="inline-flex min-w-0 items-center gap-2 text-left focus-visible:outline-none"
        >
          <span
            className={cn(
              "inline-block h-2 w-2 shrink-0 rounded-full",
              status === "running" && "animate-pulse bg-status-working",
              status === "waiting" && "bg-warning",
              status === "failed" && "bg-destructive",
              status === "stopped" && "bg-muted-foreground",
              status === "completed" && "bg-success",
            )}
            aria-hidden="true"
          />
          <span className="max-w-64 truncate text-label font-medium text-foreground">
            {displayTitle}
          </span>
        </button>

        {chipUses.length > 0 ? (
          <div className="flex items-center gap-1">
            {chipUses.map((use) => {
              const name = categoryLabel(use.category);
              const state = states.get(use.category);
              return (
                <Tooltip key={`chip-${use.category}`}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={onExpand}
                        aria-label={`${name}: ${use.names.join(", ")}`}
                        className={cn(
                          "inline-flex h-5 items-center justify-center gap-0.5 rounded-md border border-border/80 bg-background px-1 text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground",
                          state === "running" &&
                            "border-status-working/40 bg-status-working/10 text-status-working",
                          state === "waiting" && "border-warning/40 bg-warning/15 text-warning",
                          state === "failed" &&
                            "border-destructive/35 bg-destructive/10 text-destructive",
                        )}
                      >
                        <StepCategoryIcon category={use.category} className="h-3 w-3" />
                        {use.count > 1 ? (
                          <span className="text-caption tabular-nums">×{use.count}</span>
                        ) : null}
                      </button>
                    }
                  />
                  <TooltipContent>
                    <span>{name}</span>
                    <span className="max-w-52 truncate font-mono text-background/80">
                      {use.names.join(", ")}
                    </span>
                  </TooltipContent>
                </Tooltip>
              );
            })}
            {overflowCount > 0 ? (
              <span className="px-1 text-caption text-muted-foreground tabular-nums">
                +{overflowCount}
              </span>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          onClick={onExpand}
          aria-label={t`Open agent monitor`}
          className="inline-flex shrink-0 items-center gap-2 focus-visible:outline-none"
        >
          <OdometerCost costUsd={costUsd} className="text-caption" />
          <span className="font-mono text-caption text-muted-foreground tabular-nums">
            {clockLabel}
          </span>
          {graph.totalAttempts > 1 ? (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-caption text-muted-foreground tabular-nums">
              <Trans>{graph.totalAttempts} tries</Trans>
            </span>
          ) : null}
          <Maximize2 className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
        </button>
      </div>
    </TooltipProvider>
  );
}
