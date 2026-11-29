import { useLingui } from "@lingui/react/macro";
import type { StepCategory } from "@rakazo/chat-ui/tool-category";
import { cn } from "@rakazo/ui-web";
import {
  FileText,
  GitBranch,
  Globe,
  Mail,
  MessageSquare,
  Monitor,
  NotebookPen,
  ScrollText,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import { lazy, Suspense } from "react";

export function StepCategoryIcon({
  category,
  className = "h-3.5 w-3.5",
}: {
  category: StepCategory;
  className?: string;
}) {
  switch (category) {
    case "terminal":
      return <Terminal className={className} aria-hidden="true" />;
    case "files":
      return <FileText className={className} aria-hidden="true" />;
    case "search":
      return <Search className={className} aria-hidden="true" />;
    case "git":
      return <GitBranch className={className} aria-hidden="true" />;
    case "skill":
      return <ScrollText className={className} aria-hidden="true" />;
    case "docs":
      return <NotebookPen className={className} aria-hidden="true" />;
    case "web":
      return <Globe className={className} aria-hidden="true" />;
    case "mail":
      return <Mail className={className} aria-hidden="true" />;
    case "chat":
      return <MessageSquare className={className} aria-hidden="true" />;
    case "computer":
      return <Monitor className={className} aria-hidden="true" />;
    case "tool":
      return <Wrench className={className} aria-hidden="true" />;
    default:
      return <ExtendedCategoryIcon category={category} className={className} />;
  }
}

/**
 * The icons of the less common categories live in their own module, loaded the first time one is
 * drawn, so they stay out of the chat's first paint. Until then the slot is empty, at the same size.
 */
const LazyExtendedStepIcon = lazy(() =>
  import("./step-icons-extended").then((module) => ({ default: module.ExtendedStepIcon })),
);

function ExtendedCategoryIcon({
  category,
  className,
}: {
  category: StepCategory;
  className: string;
}) {
  return (
    <Suspense fallback={<span aria-hidden="true" className={className} />}>
      <LazyExtendedStepIcon category={category} className={className} />
    </Suspense>
  );
}

export function StepIconPlate({
  category,
  tone = "neutral",
  size = "md",
}: {
  category: StepCategory;
  tone?: "neutral" | "working" | "waiting" | "failed" | "done";
  size?: "sm" | "md";
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border transition-colors",
        size === "sm" ? "h-5 w-5" : "h-6 w-6",
        tone === "working" && "border-status-working/30 bg-status-working/10 text-status-working",
        tone === "waiting" && "border-warning/35 bg-warning/15 text-warning",
        tone === "failed" && "border-destructive/30 bg-destructive/10 text-destructive",
        tone === "done" && "border-success/30 bg-success/10 text-success",
        tone === "neutral" && "border-border/80 bg-background text-muted-foreground",
      )}
    >
      <StepCategoryIcon category={category} className={size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5"} />
    </span>
  );
}

/** The name of each category, as text: a visible name, and an accessible label where a name is needed. */
export function useCategoryLabel(): (category: StepCategory) => string {
  const { t } = useLingui();
  return (category) => {
    switch (category) {
      case "terminal":
        return t`Terminal`;
      case "files":
        return t`Files`;
      case "search":
        return t`Search`;
      case "git":
        return t`Source`;
      case "skill":
        return t`Skill`;
      case "docs":
        return t`Notes`;
      case "web":
        return t`Web`;
      case "mail":
        return t`Mail`;
      case "chat":
        return t`Messages`;
      case "computer":
        return t`Computer`;
      case "code":
        return t`Code`;
      case "ticket":
        return t`Tickets`;
      case "schedule":
        return t`Schedule`;
      case "calendar":
        return t`Calendar`;
      case "memory":
        return t`Memory`;
      case "bot":
        return t`Bots`;
      case "drive":
        return t`Drive`;
      case "approval":
        return t`Approval`;
      case "database":
        return t`Database`;
      case "media":
        return t`Media`;
      case "agent":
        return t`Agents`;
      case "integration":
        return t`Integration`;
      case "tool":
        return t`Tool`;
    }
  };
}

export function StepCategoryName({ category }: { category: StepCategory }) {
  const label = useCategoryLabel();
  return <>{label(category)}</>;
}
